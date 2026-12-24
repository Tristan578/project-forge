CREATE TABLE "project_scenes" (
	"project_id" uuid NOT NULL,
	"version" text NOT NULL,
	"data" jsonb NOT NULL,
	"byte_size" integer NOT NULL,
	"stored_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_scenes_project_id_version_pk" PRIMARY KEY("project_id","version")
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "save_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "scenes" jsonb;--> statement-breakpoint
ALTER TABLE "project_scenes" ADD CONSTRAINT "project_scenes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;