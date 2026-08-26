/**
 * RBAC service. Resolves a user's effective permission scopes.
 */
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { userRoles, rolePermissions, permissions } from '../db/schema.js';
import { logger } from '../logger.js';

export async function getUserPermissions(userId: string): Promise<string[]> {
  const rows = await db
    .select({ scope: permissions.scope })
    .from(userRoles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(eq(userRoles.userId, userId));
  return Array.from(new Set(rows.map((r) => r.scope)));
}

export async function getUserRoles(userId: string): Promise<string[]> {
  const rows = await db
    .select({ name: userRoles.roleId })
    .from(userRoles)
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.name);
}

/**
 * Bulk load permissions for many users at once. Used after refresh-token
 * rotation so we don't hit the DB for every request.
 */
export async function getUserPermissionsBulk(userIds: string[]): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (userIds.length === 0) return result;

  const rows = await db
    .select({ userId: userRoles.userId, scope: permissions.scope })
    .from(userRoles)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, userRoles.roleId))
    .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
    .where(inArray(userRoles.userId, userIds));

  for (const r of rows) {
    if (!result.has(r.userId)) result.set(r.userId, []);
    result.get(r.userId)!.push(r.scope);
  }

  // Dedupe
  for (const [k, v] of result) {
    result.set(k, Array.from(new Set(v)));
  }

  logger.debug({ userIds: userIds.length, result: result.size }, 'bulk perms');
  return result;
}
