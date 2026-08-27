/**
 * Instagram Graph API adapter.
 *
 * Wraps the small subset of graph.instagram.com we need for Phase 2:
 *   - OAuth code → long-lived token (60 days)
 *   - Long-lived token → refresh
 *   - Get the Instagram Business Account linked to a Facebook Page
 *   - Get the IG user profile (handle, display name, avatar)
 *   - List media (with insights)
 *   - List comments
 *
 * For Phase 3+ we'll add more methods (publish, replies, DMs).
 */
import { config } from '../config.js';
import { logger } from '../logger.js';

const GRAPH_BASE = 'https://graph.instagram.com';
const GRAPH_FACEBOOK_BASE = 'https://graph.facebook.com';
const OAUTH_BASE = 'https://api.instagram.com/oauth/authorize';
const TOKEN_BASE = 'https://api.instagram.com/oauth/access_token';

export interface IgUserShort {
  id: string;
  username: string;
  account_type?: string;
  media_count?: number;
}

export interface IgUserLong {
  id: string;
  username: string;
  name?: string;
  biography?: string;
  website?: string;
  profile_picture_url?: string;
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
}

export interface IgShortLivedTokenResponse {
  access_token: string;
  user_id: string;
}

export interface IgLongLivedTokenResponse {
  access_token: string;
  token_type: string;
  expires_in: number; // seconds
}

export interface IgRefreshTokenResponse {
  access_token: string;
  expires_in: number;
}

export class InstagramGraphError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
    message: string,
  ) {
    super(message);
    this.name = 'InstagramGraphError';
  }
}

async function get(url: string, accessToken?: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });
  if (!res.ok) {
    const body = await res.json().catch(() => undefined);
    throw new InstagramGraphError(res.status, body, `GET ${url} → ${res.status}`);
  }
  return res.json();
}

async function postForm(url: string, body: Record<string, string>): Promise<unknown> {
  const form = new URLSearchParams(body);
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new InstagramGraphError(res.status, text, `POST ${url} → ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

export function getOAuthAuthorizeUrl(state: string): string {
  if (!config.META_APP_ID || !config.META_REDIRECT_URI) {
    throw new Error('META_APP_ID and META_REDIRECT_URI must be set');
  }
  const params = new URLSearchParams({
    client_id: config.META_APP_ID,
    redirect_uri: config.META_REDIRECT_URI,
    state,
    scope: config.META_OAUTH_SCOPES,
    response_type: 'code',
  });
  return `${OAUTH_BASE}?${params.toString()}`;
}

/** Exchange the authorization code for a short-lived token. */
export async function exchangeCodeForShortLivedToken(
  code: string,
): Promise<IgShortLivedTokenResponse> {
  if (!config.META_APP_ID || !config.META_APP_SECRET || !config.META_REDIRECT_URI) {
    throw new Error('META_APP_ID, META_APP_SECRET, META_REDIRECT_URI must be set');
  }
  return (await postForm(TOKEN_BASE, {
    client_id: config.META_APP_ID,
    client_secret: config.META_APP_SECRET,
    grant_type: 'authorization_code',
    redirect_uri: config.META_REDIRECT_URI,
    code,
  })) as IgShortLivedTokenResponse;
}

/** Convert a short-lived token (1h) to a long-lived one (60d). */
export async function getLongLivedToken(
  shortLivedToken: string,
): Promise<IgLongLivedTokenResponse> {
  if (!config.META_APP_SECRET) throw new Error('META_APP_SECRET must be set');
  const url = `${GRAPH_BASE}/access_token?grant_type=ig_exchange_token&client_secret=${config.META_APP_SECRET}&access_token=${encodeURIComponent(shortLivedToken)}`;
  return (await get(url)) as IgLongLivedTokenResponse;
}

/** Refresh a long-lived token (extends the 60-day window by another 60d). */
export async function refreshLongLivedToken(
  accessToken: string,
): Promise<IgRefreshTokenResponse> {
  if (!config.META_APP_SECRET) throw new Error('META_APP_SECRET must be set');
  const url = `${GRAPH_BASE}/refresh_access_token?grant_type=ig_refresh_token&client_secret=${config.META_APP_SECRET}&access_token=${encodeURIComponent(accessToken)}`;
  return (await get(url)) as IgRefreshTokenResponse;
}

/** Fetch the IG Business account profile. */
export async function getIgUser(igUserId: string, accessToken: string): Promise<IgUserLong> {
  const fields = [
    'id',
    'username',
    'name',
    'biography',
    'website',
    'profile_picture_url',
    'followers_count',
    'follows_count',
    'media_count',
  ].join(',');
  const url = `${GRAPH_BASE}/${igUserId}?fields=${fields}&access_token=${encodeURIComponent(accessToken)}`;
  return (await get(url)) as IgUserLong;
}

export interface IgMedia {
  id: string;
  caption?: string;
  media_type: 'IMAGE' | 'VIDEO' | 'CAROUSEL_ALBUM' | 'REEL';
  media_url?: string;
  permalink?: string;
  thumbnail_url?: string;
  timestamp: string;
  username?: string;
  like_count?: number;
  comments_count?: number;
}

export interface Paginated<T> {
  data: T[];
  paging?: { cursors?: { before?: string; after?: string }; next?: string };
}

export async function listMedia(
  igUserId: string,
  accessToken: string,
  opts: { limit?: number; after?: string } = {},
): Promise<Paginated<IgMedia>> {
  const limit = Math.min(opts.limit ?? 25, 100);
  const params = new URLSearchParams({
    fields: 'id,caption,media_type,media_url,permalink,thumbnail_url,timestamp,username,like_count,comments_count',
    limit: String(limit),
    access_token: accessToken,
  });
  if (opts.after) params.set('after', opts.after);
  const url = `${GRAPH_BASE}/${igUserId}/media?${params.toString()}`;
  return (await get(url)) as Paginated<IgMedia>;
}

export interface IgMediaInsights {
  id: string;
  reach?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  views?: number;
}

export async function getMediaInsights(
  igMediaId: string,
  accessToken: string,
  metrics: string[] = ['reach', 'likes', 'comments', 'shares', 'saves'],
): Promise<IgMediaInsights> {
  const params = new URLSearchParams({
    metric: metrics.join(','),
    access_token: accessToken,
  });
  const url = `${GRAPH_BASE}/${igMediaId}/insights?${params.toString()}`;
  return (await get(url)) as IgMediaInsights;
}

export interface IgComment {
  id: string;
  text: string;
  username?: string;
  timestamp: string;
  like_count?: number;
  parent_id?: string; // null if top-level, set if reply
  replies?: { data: IgComment[] };
}

export async function listComments(
  igMediaId: string,
  accessToken: string,
  opts: { limit?: number; after?: string } = {},
): Promise<Paginated<IgComment>> {
  const limit = Math.min(opts.limit ?? 50, 100);
  const params = new URLSearchParams({
    fields: 'id,text,username,timestamp,like_count,parent_id,replies{id,text,username,timestamp,like_count}',
    limit: String(limit),
    access_token: accessToken,
  });
  if (opts.after) params.set('after', opts.after);
  const url = `${GRAPH_BASE}/${igMediaId}/comments?${params.toString()}`;
  return (await get(url)) as Paginated<IgComment>;
}

/**
 * Test the token by calling the Graph API /me endpoint. If it works, the
 * token is valid and we get the IG user id back. Used during connection
 * setup and during refresh validation.
 */
export async function pingToken(accessToken: string): Promise<IgUserShort> {
  const url = `${GRAPH_BASE}/me?access_token=${encodeURIComponent(accessToken)}`;
  return (await get(url)) as IgUserShort;
}

/** Re-export so consumers don't have to know about two base URLs. */
export const _internal = { GRAPH_BASE, GRAPH_FACEBOOK_BASE };
logger.debug('InstagramGraphAdapter loaded');
