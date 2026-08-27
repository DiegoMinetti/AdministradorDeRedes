/**
 * Drizzle schema.
 *
 * Phase 0: audit_event table.
 * Phase 1: identity, RBAC, sessions, MFA.
 */
import {
  pgTable,
  uuid,
  timestamp,
  text,
  jsonb,
  customType,
  boolean,
  integer,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

// Custom INET type (Drizzle doesn't ship with one yet)
const inetCustom = customType<{ data: string }>({
  dataType() {
    return 'inet';
  },
});

// =============================================================================
// PHASE 0
// =============================================================================

/**
 * Append-only audit log. See PLAN.md §5.5.
 */
export const auditEvent = pgTable('audit_event', {
  id: uuid('id').primaryKey().defaultRandom(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorType: text('actor_type').notNull(),
  actorId: uuid('actor_id'),
  actorLabel: text('actor_label').notNull(),
  sourceIp: inetCustom('source_ip'),
  userAgent: text('user_agent'),
  action: text('action').notNull(),
  resourceType: text('resource_type'),
  resourceId: text('resource_id'),
  accountId: uuid('account_id'),
  outcome: text('outcome').notNull(),
  metadata: jsonb('metadata'),
  requestId: uuid('request_id'),
});

// =============================================================================
// PHASE 1: IDENTITY, RBAC, MFA
// =============================================================================

export const userStatusValues = ['pending', 'active', 'disabled'] as const;
export type UserStatus = (typeof userStatusValues)[number];

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    passwordHash: text('password_hash').notNull(),

    status: text('status').notNull().default('active').$type<UserStatus>(),

    // MFA — secret is AES-256-GCM-encrypted with ENCRYPTION_KEY
    mfaSecretCiphertext: text('mfa_secret_ciphertext'),
    mfaSecretIv: text('mfa_secret_iv'),
    mfaSecretTag: text('mfa_secret_tag'),
    mfaEnrolledAt: timestamp('mfa_enrolled_at', { withTimezone: true }),
    mfaLastUsedCounter: integer('mfa_last_used_counter').notNull().default(0),
    mfaBackupCodesHashes: jsonb('mfa_backup_codes_hashes').$type<string[]>(),
    mfaBackupCodesGeneratedAt: timestamp('mfa_backup_codes_generated_at', { withTimezone: true }),

    // Brute-force protection
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    lastLoginIp: inetCustom('last_login_ip'),
  },
  (table) => ({
    emailLowerIdx: uniqueIndex('users_email_lower_idx').on(sql`lower(${table.email})`),
  }),
);

export const roles = pgTable(
  'roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    description: text('description'),
    isSystem: boolean('is_system').notNull().default(false), // can't be deleted if true
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    nameIdx: uniqueIndex('roles_name_idx').on(table.name),
  }),
);

export const permissions = pgTable(
  'permissions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    scope: text('scope').notNull(),
    description: text('description'),
  },
  (table) => ({
    scopeIdx: uniqueIndex('permissions_scope_idx').on(table.scope),
  }),
);

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: uuid('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.roleId, table.permissionId] }),
  }),
);

export const userRoles = pgTable(
  'user_roles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
    grantedBy: uuid('granted_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.roleId] }),
  }),
);

/**
 * Refresh tokens. Stored hashed (SHA-256) — if the DB leaks, tokens
 * can't be replayed. Rotation: each /refresh issues a new token and
 * revokes the old one.
 */
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    ip: inetCustom('ip'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedBy: uuid('replaced_by'),
  },
  (table) => ({
    userIdx: index('refresh_tokens_user_idx').on(table.userId),
    tokenHashIdx: uniqueIndex('refresh_tokens_token_hash_idx').on(table.tokenHash),
  }),
);

/**
 * Pending 2FA challenges. After password is verified, the user must
 * complete TOTP within 5 minutes or the challenge expires.
 */
export const mfaPendingLogins = pgTable(
  'mfa_pending_logins',
  {
    token: text('token').primaryKey(), // random 32-byte hex
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    ip: inetCustom('ip'),
    userAgent: text('user_agent'),
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (table) => ({
    userIdx: index('mfa_pending_user_idx').on(table.userId),
  }),
);

// =============================================================================
// PHASE 2: CONNECTED ACCOUNTS (Instagram, future platforms)
// =============================================================================

export const connectedAccountStatusValues = [
  'pending',     // OAuth started, awaiting callback
  'active',      // Token valid, can call Meta
  'needs_reauth', // Token expired or revoked, user must reconnect
  'disabled',    // User disconnected
] as const;
export type ConnectedAccountStatus = (typeof connectedAccountStatusValues)[number];

export const connectedAccounts = pgTable(
  'connected_accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // Owner of this connection in our app. The user who clicked "Connect".
    ownerUserId: uuid('owner_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),

    platform: text('platform').notNull(), // 'instagram' | 'tiktok' | 'x' | ...
    externalAccountId: text('external_account_id').notNull(), // IG Business Account ID
    handle: text('handle').notNull(), // @diego
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),

    // Encrypted with AES-256-GCM (same ENCRYPTION_KEY)
    accessTokenCiphertext: text('access_token_ciphertext').notNull(),
    accessTokenIv: text('access_token_iv').notNull(),
    accessTokenTag: text('access_token_tag').notNull(),
    // For long-lived tokens, Meta returns a separate secret. Store if present.
    // For 60-day tokens, this is null.
    refreshTokenCiphertext: text('refresh_token_ciphertext'),
    refreshTokenIv: text('refresh_token_iv'),
    refreshTokenTag: text('refresh_token_tag'),

    tokenType: text('token_type').notNull().default('long-lived'), // 'short-lived' | 'long-lived'
    scopes: text('scopes').array().notNull().default(sql`'{}'::text[]`),

    // When the token expires. For 60-day long-lived tokens, this is now+60d.
    // For short-lived, ~1h.
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }).notNull(),
    // When we last successfully called Meta with this token.
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),

    status: text('status').notNull().default('active').$type<ConnectedAccountStatus>(),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    // A given (platform, external_account_id) can only be linked once.
    // If a user disconnects, the row is removed; if a different user wants
    // to link the same IG account later, they get a new row.
    platformExternalIdx: uniqueIndex('connected_accounts_platform_external_idx').on(
      table.platform,
      table.externalAccountId,
    ),
    ownerIdx: index('connected_accounts_owner_idx').on(table.ownerUserId),
  }),
);

// OAuth state tokens (CSRF protection during the OAuth flow). Short-lived,
// single-use. The OAuth `state` param is a random string; we persist the
// mapping to verify the callback and discard the entry.
export const oauthStates = pgTable(
  'oauth_states',
  {
    state: text('state').primaryKey(), // random 32-byte hex
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
  },
  (table) => ({
    expiresIdx: index('oauth_states_expires_idx').on(table.expiresAt),
  }),
);

export type ConnectedAccount = typeof connectedAccounts.$inferSelect;
export type NewConnectedAccount = typeof connectedAccounts.$inferInsert;
export type OAuthState = typeof oauthStates.$inferSelect;
export type NewOAuthState = typeof oauthStates.$inferInsert;

// =============================================================================
// Type exports
// =============================================================================

export type AuditEvent = typeof auditEvent.$inferSelect;
export type NewAuditEvent = typeof auditEvent.$inferInsert;

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;

export type Role = typeof roles.$inferSelect;
export type NewRole = typeof roles.$inferInsert;

export type Permission = typeof permissions.$inferSelect;
export type NewPermission = typeof permissions.$inferInsert;

export type RefreshToken = typeof refreshTokens.$inferSelect;
export type NewRefreshToken = typeof refreshTokens.$inferInsert;

export type MfaPendingLogin = typeof mfaPendingLogins.$inferSelect;
export type NewMfaPendingLogin = typeof mfaPendingLogins.$inferInsert;
