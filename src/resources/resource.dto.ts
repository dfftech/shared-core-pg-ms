// resource.dto.ts
// Route schema of the resources: GET /content-load?query=locales.en-US.app and GET /media-load?query=photo.jpg.

import { t } from "elysia";
import type { Static } from "shared-lib-pg";

export class ResourceDto {
  static readonly QuerySchema = t.Object({
    query: t.Optional(t.String()),
  });
}

export type ResourceQuery = Static<typeof ResourceDto.QuerySchema>;
