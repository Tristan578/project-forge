-- Pixel-art jobs are stored like every other kind of generation (#10327).
-- The only statement in the file, and idempotent: see 0011.
ALTER TYPE "public"."generation_type" ADD VALUE IF NOT EXISTS 'pixel-art';
