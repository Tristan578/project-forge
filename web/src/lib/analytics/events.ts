/**
 * Vercel Web Analytics custom event tracking.
 *
 * Client-side: import { trackEvent } from '@/lib/analytics/events'
 * Server-side: import { trackServerEvent } from '@/lib/analytics/events.server'
 *
 * All events include the current environment for dashboard filtering.
 */

import { track } from '@vercel/analytics';

const env = process.env.NEXT_PUBLIC_VERCEL_ENV ?? process.env.NODE_ENV ?? 'unknown';

// ---------------------------------------------------------------------------
// Onboarding funnel
// ---------------------------------------------------------------------------

export function trackSignupComplete(tier: string): void {
  track('signup_complete', { tier, env });
}

export function trackFirstSceneCreated(): void {
  track('first_scene_created', { env });
}

export function trackFirstEntitySpawned(entityType: string): void {
  track('first_entity_spawned', { entityType, env });
}

export function trackTutorialStarted(tutorialName: string): void {
  track('tutorial_started', { tutorialName, env });
}

export function trackTutorialCompleted(tutorialName: string): void {
  track('tutorial_completed', { tutorialName, env });
}

// ---------------------------------------------------------------------------
// Core engagement
// ---------------------------------------------------------------------------

export function trackAIChatMessageSent(model: string): void {
  track('ai_chat_message_sent', { model, env });
}

export function trackAIAssetGenerated(type: string, provider: string): void {
  track('ai_asset_generated', { type, provider, env });
}

export function trackGameExported(format: string): void {
  track('game_exported', { format, env });
}

export function trackGamePublished(tier: string): void {
  track('game_published', { tier, env });
}

/** A published game was stopped because of what its own scripts did. */
export function trackPublishedGameStopped(reason: string): void {
  track('published_game_stopped', { reason, env });
}

export function trackTemplateUsed(templateName: string): void {
  track('template_used', { templateName, env });
}

export function trackPlayModeStarted(): void {
  track('play_mode_started', { env });
}

export function trackProjectCreated(): void {
  track('project_created', { env });
}

// ---------------------------------------------------------------------------
// Monetization
// ---------------------------------------------------------------------------

export function trackBYOKKeyAdded(provider: string): void {
  track('byok_key_added', { provider, env });
}

// ---------------------------------------------------------------------------
// Feature discovery
// ---------------------------------------------------------------------------

export function trackFeatureUsed(feature: string): void {
  track('feature_used', { feature, env });
}

export function trackEditorPanelOpened(panel: string): void {
  track('editor_panel_opened', { panel, env });
}

export function trackCommandDispatched(command: string): void {
  track('command_dispatched', { command, env });
}
