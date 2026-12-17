// resource.controller.ts
// Routes of the resources (the same paths as the migrations service):
//   GET /content-load?query=locales.en-US.app   JSON from the clone (folders, <name>.json, keys)
//   GET /media-load?query=photo-3.jpg           the raw file, streamed with its MIME type
// The first read after a start can wait for the clone, so these requests get a long idle timeout.

import type { ResponseType } from "dff-util";
import type { Elysia } from "elysia";
import { keepRequestOpen, type ServerRequest } from "../shared/request-timeout.ts";
import { ResourceDto, type ResourceQuery } from "./resource.dto.ts";
import type { ResourceService } from "./resource.service.ts";

const MEDIA_CACHE_CONTROL = "public, max-age=3600";

const DEFAULT_MEDIA_TYPE = "application/octet-stream";

type QueryContext = ServerRequest & { query: ResourceQuery };

export class ResourceController {
  private readonly service: ResourceService;

  constructor(service: ResourceService) {
    this.service = service;
  }

  async LoadContent(context: QueryContext): Promise<ResponseType> {
    keepRequestOpen(context);
    const dataPath = context.query.query ?? "";
    const data = await this.service.LoadContentService(dataPath);
    return { status: 200, data };
  }

  async LoadMedia(context: QueryContext): Promise<Response> {
    keepRequestOpen(context);
    const name = context.query.query ?? "";
    const path = await this.service.FindMediaService(name);
    const file = Bun.file(path);
    const headers = {
      "Content-Type": file.type || DEFAULT_MEDIA_TYPE,
      "Content-Length": String(file.size),
      "Cache-Control": MEDIA_CACHE_CONTROL,
    };
    const init = { status: 200, headers };
    return new Response(file, init);
  }

  register(app: Elysia): void {
    const loadContent = this.LoadContent.bind(this);
    const loadMedia = this.LoadMedia.bind(this);
    const queryOptions = { query: ResourceDto.QuerySchema };
    app.get("/content-load", queryOptions, loadContent);
    app.get("/media-load", queryOptions, loadMedia);
  }
}
