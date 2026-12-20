/**
 * POST /api/stripe/webhook — Stripe webhook handler.
 *
 * Verifies Stripe signature, processes subscription lifecycle events
 * (checkout completed, subscription updated/deleted, invoice paid/failed),
 * and syncs billing state to the database. Uses event-level idempotency
 * via claimEvent() — safe to replay on webhook redelivery.
 */

import { NextResponse } from 'next/server';
import Stripe from 'stripe';
import { eq } from 'drizzle-orm';
import { getDb, queryWithResilience } from '@/lib/db/client';
import { users } from '@/lib/db/schema';
import type { Tier } from '@/lib/db/schema';
import { creditAddonTokens } from '@/lib/tokens/service';
import { updateUserStripe } from '@/lib/auth/user-service';
import type { TokenPackage } from '@/lib/tokens/pricing';
import {
  claimEvent,
  releaseEvent,
  finalizeEvent,
} from '@/lib/billing/webhookIdempotency';
import {
  handleSubscriptionCreated,
  handleSubscriptionUpdated,
  handleSubscriptionDeleted,
  handleInvoicePaid,
  handleInvoicePaymentFailed,
  handleChargeRefunded,
  handleEntitlementsUpdated,
} from '@/lib/billing/subscription-lifecycle';
import { customerIdFromSummary, featuresFromSummary } from '@/lib/billing/entitlements';
import {
  customerBillingRestriction,
  subscriptionBillingRestriction,
  cancelRestrictedSubscription,
  isSanctionsRefund,
  logRefusedFulfilment,
  refuseRestrictedCheckout,
} from '@/lib/billing/sanctionsFulfilment';
import { captureException, sentryLogger } from '@/lib/monitoring/sentry-server';
import { getStripe } from '@/lib/billing/stripe-client';
import {
  isCheckoutHeldForReview,
  handleReviewOpened,
  handleReviewClosed,
  handleDisputeCreated,
} from '@/lib/billing/radar-review';
import { redactedJson } from '@/lib/api/errors';
import { withEgressGuard } from '@/lib/security/egressGuard';

// Map Stripe price IDs to tiers
function tierFromPriceId(priceId: string): Tier | null {
  const map: Record<string, Tier> = {
    [process.env.STRIPE_PRICE_STARTER ?? '']: 'hobbyist',
    [process.env.STRIPE_PRICE_CREATOR ?? '']: 'creator',
    [process.env.STRIPE_PRICE_STUDIO ?? '']: 'pro',
  };
  return map[priceId] ?? null;
}

/** Extract Stripe customer ID string from a customer field (string or object). */
function resolveCustomerId(
  customer: string | Stripe.Customer | Stripe.DeletedCustomer | null
): string | null {
  if (!customer) return null;
  return typeof customer === 'string' ? customer : customer.id;
}

async function POST_impl(req: Request) {
  const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET;
  if (!WEBHOOK_SECRET) {
    return NextResponse.json({ error: 'Stripe webhook secret not configured' }, { status: 500 });
  }

  const body = await req.text();
  const sig = req.headers.get('stripe-signature');
  if (!sig) {
    return NextResponse.json({ error: 'Missing stripe-signature' }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(body, sig, WEBHOOK_SECRET);
  } catch {
    return redactedJson({ error: 'Invalid signature' }, { status: 400 });
  }

  // Idempotency: atomically claim the event so only one concurrent
  // delivery processes it. If claimEvent returns false, another request
  // already owns this event ID.
  if (!(await claimEvent(event.id, 'stripe'))) {
    return NextResponse.json({ received: true, duplicate: true });
  }

  try {
    await processEvent(event);
  } catch (err) {
    // Processing failed — release the claim so Stripe can redeliver.
    // If releaseEvent itself fails, the short in-flight TTL (5 min)
    // will auto-expire the claim, allowing Stripe to retry.
    try {
      await releaseEvent(event.id, 'stripe');
    } catch (releaseErr) {
      console.error(`[stripe-webhook] Failed to release claim for ${event.id}:`, releaseErr);
      // Double failure (handler + release) leaves the event claimed until the
      // 5-min in-flight TTL expires — worth a searchable Sentry Logs entry,
      // distinct from the captureException below for the original handler
      // error (PF-967 / #8956).
      sentryLogger.error('webhook release failed', { eventId: event.id });
    }
    captureException(err, { route: '/api/stripe/webhook', eventType: event.type, eventId: event.id });
    console.error(`[stripe-webhook] Error processing ${event.type} (${event.id}):`, err);
    // Return 500 so Stripe retries the webhook delivery.
    return redactedJson({ error: 'Processing failed' }, { status: 500 });
  }

  // Processing succeeded — extend the claim TTL to the full 72h window
  // so this event is considered "processed" and duplicates are rejected.
  // If finalization fails, do NOT release the claim: the event was already
  // processed, and releasing would allow duplicate processing on redeliver.
  try {
    await finalizeEvent(event.id);
  } catch (err) {
    console.error(`[stripe-webhook] Failed to finalize claim for ${event.id}:`, err);
    captureException(err, { route: '/api/stripe/webhook', eventType: event.type, eventId: event.id, phase: 'finalize' });
  }

  return NextResponse.json({ received: true });
}

async function processEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    // -----------------------------------------------------------
    // New subscription created
    // -----------------------------------------------------------
    case 'customer.subscription.created': {
      const subscription = event.data.object as Stripe.Subscription;
      const customerId = resolveCustomerId(subscription.customer);
      if (!customerId) break;

      const priceId = subscription.items.data[0]?.price?.id;
      const tier = priceId ? tierFromPriceId(priceId) : null;
      if (!tier) break;

      // Sanctions (#9331): grant no paid plan when the customer's saved billing
      // address, or the address on the Checkout Session that created this
      // subscription, is in a listed jurisdiction. The session is read too
      // because this event can arrive before Checkout saves the address on the
      // customer. `checkout.session.completed` cancels and refunds the
      // subscription itself.
      const restricted = await subscriptionBillingRestriction(getStripe(), customerId, subscription.id);
      if (restricted) {
        logRefusedFulfilment('subscription.created not granted', restricted, { customerId, subscriptionId: subscription.id });
        break;
      }

      await handleSubscriptionCreated(customerId, subscription.id, tier);
      try { const { trackSubscriptionStarted } = await import('@/lib/analytics/events.server'); await trackSubscriptionStarted(tier); } catch { /* analytics non-critical */ }
      break;
    }

    // -----------------------------------------------------------
    // Subscription updated (tier change, status change, etc.)
    // -----------------------------------------------------------
    case 'customer.subscription.updated': {
      const subscription = event.data.object as Stripe.Subscription;
      const customerId = resolveCustomerId(subscription.customer);
      if (!customerId) break;

      const priceId = subscription.items.data[0]?.price?.id;
      const tier = priceId ? tierFromPriceId(priceId) : null;
      if (!tier) break;

      await handleSubscriptionUpdated(
        customerId,
        subscription.id,
        tier,
        subscription.status,
        {
          // Sanctions (#9331): an upgrade (e.g. a plan switch in the billing
          // portal) is a new sale; refuse it for a listed billing address.
          // Looked up only when the update is an upgrade.
          refuseUpgrade: async () => {
            const restricted = await subscriptionBillingRestriction(getStripe(), customerId, subscription.id);
            if (!restricted) return false;
            // TODO(#9331): refund the proration charged for the refused upgrade.
            logRefusedFulfilment('subscription upgrade not granted', restricted, { customerId, subscriptionId: subscription.id });
            return true;
          },
        }
      );
      break;
    }

    // -----------------------------------------------------------
    // Subscription cancelled / deleted
    // -----------------------------------------------------------
    case 'customer.subscription.deleted': {
      const subscription = event.data.object as Stripe.Subscription;
      const customerId = resolveCustomerId(subscription.customer);
      if (!customerId) break;

      await handleSubscriptionDeleted(customerId, subscription.id);
      break;
    }

    // -----------------------------------------------------------
    // Stripe Entitlements — active feature set changed (PF-911 / #8821).
    // Persist the customer's active feature lookup_keys so the web client can
    // gate canUseAI/canUseMCP/canPublish off Stripe entitlements instead of the
    // hand-rolled tier flags. No-op for unknown customers; safe to replay.
    // -----------------------------------------------------------
    case 'entitlements.active_entitlement_summary.updated': {
      const summary = event.data.object as unknown;
      const customerId = customerIdFromSummary(summary);
      if (!customerId) break;

      // Sanctions (#9331): grant no paid feature to a listed billing address.
      // An empty summary (features removed) always applies.
      if (featuresFromSummary(summary).length > 0) {
        const restricted = await customerBillingRestriction(getStripe(), customerId);
        if (restricted) {
          logRefusedFulfilment('entitlements not granted', restricted, { customerId });
          break;
        }
      }

      await handleEntitlementsUpdated(customerId, summary);
      break;
    }

    // -----------------------------------------------------------
    // Invoice paid -- monthly renewal token grant
    // -----------------------------------------------------------
    case 'invoice.paid': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = resolveCustomerId(invoice.customer);
      if (!customerId) break;

      // Dahlia and later API versions (the client pins 2026-10-28.endive) nest subscription under
      // invoice.parent; pre-dahlia payloads use top-level invoice.subscription. Webhook payloads follow
      // the Dashboard endpoint's own API version, not the client pin, so keep both reads until that
      // endpoint is confirmed on dahlia or later.
      const subField = invoice.parent?.subscription_details?.subscription
        ?? (invoice as unknown as { subscription?: string | { id: string } | null }).subscription
        ?? null;
      const subscriptionId =
        typeof subField === 'string'
          ? subField
          : (subField && typeof subField === 'object' && 'id' in subField) ? subField.id : null;

      // Sanctions (#9331): no renewal grant or rollover for a subscription
      // whose buyer is in a listed jurisdiction, and no charge kept for it: the
      // subscription is cancelled and this invoice's payment refunded. This
      // covers the first invoice of a refused subscription (which would
      // otherwise roll the user's remaining monthly tokens into the permanent
      // addon balance) and a renewal after a subscriber's billing address
      // moves to a listed jurisdiction. A refund/cancel failure throws, so the
      // event is released and Stripe redelivers it.
      if (subscriptionId) {
        const stripe = getStripe();
        const restricted = await subscriptionBillingRestriction(stripe, customerId, subscriptionId);
        if (restricted) {
          logRefusedFulfilment('invoice.paid not granted; cancelling and refunding', restricted, { customerId, subscriptionId, invoiceId: invoice.id });
          await cancelRestrictedSubscription(stripe, subscriptionId, invoice.id, restricted);
          break;
        }
      }

      await handleInvoicePaid(customerId, invoice.id, subscriptionId);
      break;
    }

    // -----------------------------------------------------------
    // Invoice payment failed -- grace period handling
    // -----------------------------------------------------------
    case 'invoice.payment_failed': {
      const invoice = event.data.object as Stripe.Invoice;
      const customerId = resolveCustomerId(invoice.customer);
      if (!customerId) break;

      const attemptCount = invoice.attempt_count ?? 1;
      const nextAttempt = invoice.next_payment_attempt
        ? new Date(invoice.next_payment_attempt * 1000)
        : null;

      await handleInvoicePaymentFailed(
        customerId,
        invoice.id,
        attemptCount,
        nextAttempt
      );
      break;
    }

    // -----------------------------------------------------------
    // Charge refunded — reverse addon token credits (PF-480)
    // -----------------------------------------------------------
    case 'charge.refunded': {
      const charge = event.data.object as Stripe.Charge;
      const customerId = resolveCustomerId(charge.customer);
      if (!customerId) break;

      // A refund of a purchase refused under the sanctions policy (#9331):
      // nothing was granted, so there is nothing to claw back.
      if (isSanctionsRefund(charge)) break;

      const paymentIntentId =
        typeof charge.payment_intent === 'string'
          ? charge.payment_intent
          : charge.payment_intent?.id ?? null;

      await handleChargeRefunded(
        customerId,
        charge.id,
        charge.amount_refunded,
        charge.amount,
        paymentIntentId
      );
      break;
    }

    // -----------------------------------------------------------
    // Radar fraud review opened — token grant held pending verdict (PF-913)
    // -----------------------------------------------------------
    case 'review.opened': {
      const review = event.data.object as Stripe.Review;
      await handleReviewOpened(review);
      break;
    }

    // -----------------------------------------------------------
    // Radar fraud review closed — release the held grant iff approved (PF-913)
    // -----------------------------------------------------------
    case 'review.closed': {
      const review = event.data.object as Stripe.Review;
      await handleReviewClosed(review, getStripe());
      break;
    }

    // -----------------------------------------------------------
    // Charge disputed — claw back any granted token credit (PF-913)
    // -----------------------------------------------------------
    case 'charge.dispute.created': {
      const dispute = event.data.object as Stripe.Dispute;
      await handleDisputeCreated(dispute, getStripe());
      break;
    }

    // -----------------------------------------------------------
    // Checkout completed: sanctions check (both modes), then the one-time
    // payment (token add-on purchase) is credited
    // -----------------------------------------------------------
    case 'checkout.session.completed': {
      const session = event.data.object as Stripe.Checkout.Session;

      // Sanctions (#9331): a buyer whose billing address (or, for a one-time
      // payment, card) is in a listed jurisdiction gets nothing; the payment
      // is refunded and a subscription cancelled.
      if (session.mode === 'payment' || session.mode === 'subscription') {
        if (await refuseRestrictedCheckout(getStripe(), session)) break;
      }
      if (session.mode !== 'payment') break;

      const userId = session.metadata?.userId;
      const pkg = session.metadata?.package as TokenPackage | undefined;
      const paymentIntent =
        typeof session.payment_intent === 'string'
          ? session.payment_intent
          : session.payment_intent?.id;

      if (userId && pkg && paymentIntent) {
        // Radar fraud-review hold (PF-913): when the flag is on and the payment
        // is flagged for manual review, DEFER the credit. The grant is released
        // later by `review.closed { approved }`. When the flag is off, or the
        // payment is not under review, this returns false and we credit now —
        // identical to the pre-PF-913 behaviour.
        if (await isCheckoutHeldForReview(paymentIntent, getStripe())) {
          console.info(
            `[stripe-webhook] Token-pack credit held for Radar review (pi=${paymentIntent}, user=${userId}).`
          );
          break;
        }

        await creditAddonTokens(userId, pkg, paymentIntent);

        // Save Stripe customer ID if not already stored
        if (session.customer) {
          const stripeCustomerId = resolveCustomerId(session.customer);
          if (stripeCustomerId) {
            const [user] = await queryWithResilience(() => getDb()
              .select({ id: users.id, stripeCustomerId: users.stripeCustomerId })
              .from(users)
              .where(eq(users.id, userId))
              .limit(1));

            if (user && !user.stripeCustomerId) {
              await updateUserStripe(userId, stripeCustomerId);
            }
          }
        }
      }
      break;
    }
  }
}

// Egress guard (#9736): every response this route returns leaves through the
// one redaction chokepoint. See `src/lib/security/egressGuard.ts`.
export const POST = withEgressGuard(POST_impl);
