CREATE TABLE "published_game_assets" (
	"game_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"blob_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"origin" text NOT NULL,
	CONSTRAINT "published_game_assets_game_id_asset_id_pk" PRIMARY KEY("game_id","asset_id")
);
--> statement-breakpoint
ALTER TABLE "published_game_assets" ADD CONSTRAINT "published_game_assets_game_id_published_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."published_games"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "published_game_assets" ADD CONSTRAINT "published_game_assets_blob_id_asset_blobs_id_fk" FOREIGN KEY ("blob_id") REFERENCES "public"."asset_blobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_published_game_assets_blob" ON "published_game_assets" USING btree ("blob_id");