import {
  DEFAULT_MASK_KEYS,
  parseBoolean,
  parseKafkaSasl,
  parseList,
  parseLogLevel,
  parseNumber,
  parseText,
  type AppConfig,
  type ModuleDefinition,
} from "shared-lib-pg";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };
import { MODULES } from "./modules.ts";

const BASE_NAME = parseText(process.env.BASE_NAME, "-");

const workingDir = process.cwd();

/** Default clone dir of the migration repo (MIGRATION_DIR overrides it, e.g. a writable volume). */
const DEFAULT_REPO_DIR = join(workingDir, ".migration");

const PREFIX = BASE_NAME.toUpperCase();

function readEnv(key: string): string | undefined {
  const name = `${PREFIX}_${key}`;
  return process.env[name];
}

const maskKeys = parseList(readEnv("LOG_MASK_KEYS"), []);

const kafkaSasl = parseKafkaSasl(readEnv("KAFKA_USERNAME"), readEnv("KAFKA_PASSWORD"), readEnv("KAFKA_SASL_MECHANISM"));

const disabledModules = parseList(readEnv("MODULES_DISABLED"), []);

const modules: ModuleDefinition[] = MODULES;

export const appConfig: AppConfig = {
  baseName: BASE_NAME,
  serviceName: parseText(readEnv("SERVICE_NAME"), "shared-core-pg-ms"),
  version: packageJson.version,
  server: {
    port: parseNumber(process.env.PORT, 4000),
    hostname: parseText(process.env.HOST, "0.0.0.0"),
    isSignalHandled: true,
  },
  db: {
    url: parseText(readEnv("DB_URL"), ""),
    poolSize: parseNumber(readEnv("DB_POOL_SIZE"), 10),
    idleTimeoutMs: parseNumber(readEnv("DB_IDLE_TIMEOUT_MS"), 20_000),
    connectTimeoutMs: parseNumber(readEnv("DB_CONNECT_TIMEOUT_MS"), 10_000),
  },
  jwt: {

    secret: parseText(readEnv("API_JWT_SECRET"), "API_JWT_SECRET"),
    key: parseText(readEnv("API_JWT_KEY"), "API_JWT_KEY"),
    expiresIn: parseNumber(readEnv("API_JWT_EXPIRES_IN"), 900),
    maxExpiresIn: parseNumber(readEnv("API_JWT_MAX_EXPIRES_IN"), 36_000),
  },
  log: {
    level: parseLogLevel(readEnv("LOG_LEVEL"), "info"),
    isResponseLogged: parseBoolean(readEnv("LOG_RESPONSE"), true),
    maskKeys: [...DEFAULT_MASK_KEYS, ...maskKeys],
  },
  kafka: {
    brokers: parseList(readEnv("KAFKA_BROKERS"), ["192.168.1.2:29094"]),
    clientId: parseText(readEnv("KAFKA_CLIENT_ID"), "shared-migrations-pg-ms"),
    isSsl: parseBoolean(readEnv("KAFKA_SSL"), false),
    sasl: kafkaSasl,
    tenantTriggerTopic: parseText(readEnv("KAFKA_TENANT_TRIGGER_TOPIC"), BASE_NAME+"_TENANT_TRIGGER_ID"),
    log: {
      isEnabled: parseBoolean(readEnv("KAFKA_LOG_SEND"), false),
      topic: parseText(readEnv("KAFKA_LOG_TOPIC"), "app-logs"),
      flushMs: parseNumber(readEnv("KAFKA_LOG_FLUSH_MS"), 500),
      batchSize: parseNumber(readEnv("KAFKA_LOG_BATCH_SIZE"), 200),
      queueMax: parseNumber(readEnv("KAFKA_LOG_QUEUE_MAX"), 10_000),
    },
  },
  http: {
    apiBaseUrl: parseText(readEnv("API_BASE_URL"), ""),
  },
  modules,
  disabledModules,
};

function readRaw(key: string): string {
  return readEnv(key) ?? "";
}

/** Git repo of src/migrations (SQL under pg/) and src/resources (locales/, media/ ...), cloned into dir. */
export type RepoConfig = {
  url: string;
  token: string;
  branch: string;
  dir: string;
};

export type ServiceConfig = {

  encryptKey: string;

  repo: RepoConfig;

  /** Seconds after exp in which /jwt-regenerate still accepts the token. Keep equal to APISIX lifetime_grace_period. */
  jwtGracePeriod: number;

  /** Name of the HttpOnly cookie that carries the access token. */
  tokenCookieName: string;

  mail: {
    user: string;
    pass: string;
    host: string;
    port: string;
    service: string;
    fromEmail: string;
    fromName: string;
    encryption: string;
    secure: string;
  };

  mailGraph: {
    tenantId: string;
    clientId: string;
    clientSecret: string;
    sender: string;
  };

  s3: {
    publicBucket: string;
    privateBucket: string;
    accessKey: string;
    secretKey: string;
    region: string;
    endpoint: string;
    folder: string;
    baseUrl: string;
    expires: string;
  };
};

export const serviceConfig: ServiceConfig = {
  encryptKey: readRaw("ENCRYPT_KEY"),
  repo: {
    url: parseText(readEnv("REPO_URL"), ""),
    token: parseText(readEnv("REPO_TOKEN"), ""),
    branch: parseText(readEnv("REPO_BRANCH"), "main"),
    dir: parseText(process.env.MIGRATION_DIR, DEFAULT_REPO_DIR),
  },
  jwtGracePeriod: parseNumber(readEnv("API_JWT_GRACE_PERIOD"), 900),
  tokenCookieName: parseText(readEnv("API_TOKEN_COOKIE"), "token"),
  mail: {
    user: readRaw("MAIL_USER"),
    pass: readRaw("MAIL_PASS"),
    host: readRaw("MAIL_HOST"),
    port: readRaw("MAIL_PORT"),
    service: readRaw("MAIL_SERVICE"),
    fromEmail: readRaw("MAIL_FROM_EMAIL"),
    fromName: readRaw("MAIL_FROM_NAME"),
    encryption: readRaw("MAIL_ENCRYPTION"),
    secure: readRaw("MAIL_SECURE"),
  },
  mailGraph: {
    tenantId: readRaw("MAIL_GRAPH_TENANT_ID"),
    clientId: readRaw("MAIL_GRAPH_CLIENT_ID"),
    clientSecret: readRaw("MAIL_GRAPH_CLIENT_SECRET"),
    sender: readRaw("MAIL_GRAPH_SENDER"),
  },
  s3: {
    publicBucket: readRaw("S3_PUBLIC_BUCKET"),
    privateBucket: readRaw("S3_PRIVATE_BUCKET"),
    accessKey: readRaw("S3_ACCESS_KEY"),
    secretKey: readRaw("S3_SECRET_KEY"),
    region: readRaw("S3_REGION"),
    endpoint: readRaw("S3_ENDPOINT"),
    folder: readRaw("S3_FOLDER"),
    baseUrl: readRaw("S3_BASE_URL"),
    expires: readRaw("S3_EXPIRES"),
  },
};
