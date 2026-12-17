UPDATE "environment" AS "e" SET "name" = 'default', "updated_at" = now()
WHERE "e"."name" = 'scratch'
  AND NOT EXISTS (
    SELECT 1 FROM "environment" AS "other"
    WHERE "other"."organization_id" = "e"."organization_id" AND "other"."name" = 'default'
  );
