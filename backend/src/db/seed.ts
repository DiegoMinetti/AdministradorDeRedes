/**
 * Seed script: roles, permissions, and an initial Owner user.
 *
 * Run with: npm run db:seed
 *
 * The Owner email and password come from the `INITIAL_OWNER_EMAIL` and
 * `INITIAL_OWNER_PASSWORD` env vars. If unset, the seed prints the
 * generated password to stdout (only on first run).
 */
import { db, pool } from './client.js';
import { users, roles, permissions, rolePermissions, userRoles } from './schema.js';
import { hashPassword } from '../lib/crypto.js';
import { randomBytes } from 'node:crypto';
import { logger } from '../logger.js';
import { sql } from 'drizzle-orm';

// =============================================================================
// Canonical role + permission catalog (mirrors PLAN.md §5.2)
// =============================================================================

const ROLES = [
  { name: 'owner', description: 'Full access including user management and audit log', isSystem: true },
  { name: 'admin', description: 'Manage accounts, users (except other admins), settings', isSystem: true },
  { name: 'editor', description: 'Create, schedule, publish content; reply to comments', isSystem: true },
  { name: 'moderator', description: 'Reply, hide, delete comments and DMs only', isSystem: true },
  { name: 'viewer', description: 'Read-only access to posts, insights, comments', isSystem: true },
  { name: 'api_service', description: 'Non-human account for external API integrations', isSystem: true },
];

const PERMISSIONS = [
  'account:read', 'account:connect', 'account:disconnect',
  'post:read', 'post:create', 'post:schedule', 'post:publish', 'post:delete',
  'comment:read', 'comment:reply', 'comment:hide', 'comment:delete',
  'dm:read', 'dm:send',
  'insights:read',
  'user:invite', 'user:manage', 'user:read',
  'api_key:manage', 'audit:read', 'settings:manage',
  'notification:manage', 'webhook_out:manage',
];

const ROLE_PERMISSIONS: Record<string, string[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  editor: [
    'account:read', 'post:read', 'post:create', 'post:schedule',
    'post:publish', 'post:delete', 'comment:read', 'comment:reply', 'insights:read',
  ],
  moderator: [
    'account:read', 'post:read', 'comment:read', 'comment:reply',
    'comment:hide', 'comment:delete', 'dm:read', 'dm:send',
  ],
  viewer: ['account:read', 'post:read', 'comment:read', 'insights:read'],
  api_service: [],
};

function randomPassword(length = 24): string {
  const alpha = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const buf = randomBytes(length);
  let s = '';
  for (let i = 0; i < length; i++) s += alpha[buf[i] % alpha.length];
  return s;
}

async function seedRolesAndPermissions() {
  for (const scope of PERMISSIONS) {
    await db
      .insert(permissions)
      .values({ scope, description: scope })
      .onConflictDoNothing();
  }

  for (const r of ROLES) {
    await db
      .insert(roles)
      .values({ name: r.name, description: r.description, isSystem: r.isSystem })
      .onConflictDoNothing();
  }

  const allRoles = await db.select().from(roles);
  const allPerms = await db.select().from(permissions);
  const roleByName = new Map(allRoles.map((r) => [r.name, r]));
  const permByScope = new Map(allPerms.map((p) => [p.scope, p]));

  for (const [roleName, scopes] of Object.entries(ROLE_PERMISSIONS)) {
    const role = roleByName.get(roleName);
    if (!role) continue;
    for (const scope of scopes) {
      const perm = permByScope.get(scope);
      if (!perm) continue;
      await db
        .insert(rolePermissions)
        .values({ roleId: role.id, permissionId: perm.id })
        .onConflictDoNothing();
    }
  }
}

async function seedInitialOwner() {
  const email = (process.env.INITIAL_OWNER_EMAIL || 'admin@adr.local').toLowerCase();

  const countResult = await db.execute<{ count: string }>(sql`select count(*)::text as count from users`);
  const count = (countResult.rows[0] as { count: string } | undefined)?.count ?? '0';
  if (Number(count) > 0) {
    logger.info('Users table is not empty — skipping initial Owner creation');
    return;
  }

  const password = process.env.INITIAL_OWNER_PASSWORD || randomPassword(24);
  const hash = await hashPassword(password);

  const [user] = await db
    .insert(users)
    .values({
      email,
      displayName: 'Owner',
      passwordHash: hash,
      status: 'active',
    })
    .returning();

  const ownerRole = (await db.select().from(roles)).find((r) => r.name === 'owner');
  if (ownerRole) {
    await db.insert(userRoles).values({ userId: user.id, roleId: ownerRole.id });
  }

  logger.info({ email }, 'Initial Owner user created');
  if (!process.env.INITIAL_OWNER_PASSWORD) {
    // eslint-disable-next-line no-console
    console.log(`\n  → Initial Owner email:    ${email}`);
    // eslint-disable-next-line no-console
    console.log(`  → Initial Owner password: ${password}`);
    // eslint-disable-next-line no-console
    console.log('  → Save it now; you won\'t see it again.\n');
  }
}

async function main() {
  logger.info('Seeding roles and permissions…');
  await seedRolesAndPermissions();
  logger.info('Roles and permissions seeded');

  logger.info('Seeding initial Owner user…');
  await seedInitialOwner();

  logger.info('Seed complete');
  await pool.end();
}

main().catch((err) => {
  logger.fatal({ err }, 'Seed failed');
  process.exit(1);
});
