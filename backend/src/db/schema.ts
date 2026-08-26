/**
 * Drizzle schema. Phase 0 only seeds the audit_event table as a sanity check
 * that the migration system is wired up. Real tables (users, roles, etc.) are
 * added in subsequent phases.
 */
import { pgTable, uuid, timestamp, text, jsonb, customType } from 'drizzle-orm/pg-core';

// Custom INET type (Drizzle doesn't ship with one yet)
const inet = customType<{ data: string }>({
  dataType() {
    return 'inet';
  },
});

/**
 * Append-only audit log. See PLAN.md §5.5.
 *
 * Even though no application code writes here yet, the table exists so the
 * migration system proves itself end-to-end in Phase 0.
 */
export const auditEvent = pgTable('audit_event', {
  id: uuid('id').primaryKey().defaultRandom(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
  actorType: text('actor_type').notNull(), // 'user' | 'api_key' | 'system' | 'webhook'
  actorId: uuid('actor_id'),
  actorLabel: text('actor_label').notNull(),
  sourceIp: inet('source_ip'),
  userAgent: text('user_agent'),
  action: text('action').notNull(), // 'post.published' | 'user.invited' | etc.
  resourceType: text('resource_type'),
  resourceId: text('resource_id'),
  accountId: uuid('account_id'),
  outcome: text('outcome').notNull(), // 'success' | 'failure' | 'denied'
  metadata: jsonb('metadata'),
  requestId: uuid('request_id'),
  // prevHash / hash added in Phase 7+ (hash chain). Deferred because it
  // requires hash computation helpers that aren't needed yet.
});

export type AuditEvent = typeof auditEvent.$inferSelect;
export type NewAuditEvent = typeof auditEvent.$inferInsert;
