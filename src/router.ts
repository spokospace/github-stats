import type { Env } from './types';
import { fetchLanguages, fetchStats, fetchStreak, fetchRepos, fetchContributions } from './github';
import { renderLangs } from './renderers/langs';
import { renderStats } from './renderers/stats';
import { renderStreak } from './renderers/streak';
import { renderRepos } from './renderers/repos';
import { renderContrib } from './renderers/contrib';
import { renderTrophies } from './renderers/trophies';
import { renderStack } from './renderers/stack';
import { renderProfile } from './renderers/profile';
import { renderIcon } from './renderers/icon';
import { buildTheme } from './svg/theme';
import { normalizeHex } from './svg/utils';
import { renderDoc } from './doc';
import { renderIconsGallery } from './renderers/icons-gallery';

// Override via wrangler.toml [vars] for your own deployment:
const OWNERS = ['spokospace', 'polo-blue'];
const PRIMARY = OWNERS[0];
const TTL = 86400; // 24h cache
const STACK_TTL = TTL * 7;
const CACHE_KEYS = ['langs:v2', 'stats:2', 'streak:2', 'streak:3', 'repos', 'contrib'];

function svgResponse(body: string, ttl = TTL): Response {
  return new Response(body, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': `public, max-age=${ttl}, stale-while-revalidate=3600`,
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function cached<T>(kv: KVNamespace, key: string, fn: () => Promise<T>): Promise<T> {
  const hit = await kv.get(key, 'json') as T | null;
  if (hit) return hit;
  const data = await fn();
  await kv.put(key, JSON.stringify(data), { expirationTtl: TTL });
  return data;
}

// Only the documentation page belongs in search results. Every other response
// is an image, an API answer or an error, and Search Console reported the SVG
// endpoints (e.g. /icon?name=Vue, linked from /icons) as soft 404s, so they
// all carry noindex. They stay crawlable: a robots.txt block would hide the
// header from Google and keep the URLs in the report.
const ROBOTS_TXT = 'User-agent: *\nAllow: /\n';

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const response = await route(request, env, url, path);
  if (path !== '/') response.headers.set('X-Robots-Tag', 'noindex');
  return response;
}

async function route(request: Request, env: Env, url: URL, path: string): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { headers: { 'Access-Control-Allow-Origin': '*' } });
  }

  const params = url.searchParams;
  const theme = buildTheme(params);

  try {
    switch (path) {
      case '/': {
        return new Response(renderDoc(url.origin), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      case '/robots.txt': {
        return new Response(ROBOTS_TXT, {
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
      case '/langs': {
        const excludeRepos = params
          .getAll('exclude_repo')
          .flatMap(value => value.split(','))
          .map(repo => repo.trim().toLowerCase())
          .filter(Boolean)
          .filter((repo, index, all) => all.indexOf(repo) === index);
        const cacheKey = excludeRepos.length
          ? `langs:v2:${excludeRepos.sort().join(',')}`
          : 'langs:v2';
        const data = await cached(env.KV, cacheKey, () => fetchLanguages(env.GITHUB_TOKEN, OWNERS, excludeRepos));
        return svgResponse(renderLangs(data, theme));
      }
      case '/stats': {
        const data = await cached(env.KV, 'stats:2', () => fetchStats(env.GITHUB_TOKEN, OWNERS));
        return svgResponse(renderStats(data, theme));
      }
      case '/streak': {
        const data = await cached(env.KV, 'streak:3', () => fetchStreak(env.GITHUB_TOKEN, [PRIMARY]));
        return svgResponse(renderStreak(data, theme));
      }
      case '/repos': {
        const data = await cached(env.KV, 'repos', () => fetchRepos(env.GITHUB_TOKEN, OWNERS));
        return svgResponse(renderRepos(data, theme));
      }
      case '/contrib': {
        const data = await cached(env.KV, 'contrib', () => fetchContributions(env.GITHUB_TOKEN, [PRIMARY]));
        return svgResponse(renderContrib(data, theme));
      }
      case '/trophies': {
        const data = await cached(env.KV, 'stats:2', () => fetchStats(env.GITHUB_TOKEN, OWNERS));
        return svgResponse(renderTrophies(data, theme));
      }
      case '/profile': {
        const [pStats, pStreak] = await Promise.all([
          cached(env.KV, 'stats:2', () => fetchStats(env.GITHUB_TOKEN, OWNERS)),
          cached(env.KV, 'streak:3', () => fetchStreak(env.GITHUB_TOKEN, [PRIMARY])),
        ]);
        const rawHide = params.get('hide');
        const hide = new Set(
          rawHide === null
            ? ['contributions', 'streak']
            : rawHide.split(',').map((k: string) => k.trim().toLowerCase()).filter(Boolean)
        );
        return svgResponse(renderProfile(pStats, pStreak, theme, hide, params.get('avatar') === '1'));
      }
      case '/stack': {
        const techsParam = params.get('techs') ?? 'Laravel,Vue,Astro,TypeScript,Tailwind,PHP,Node.js,WordPress';
        return svgResponse(renderStack(techsParam.split(',').map(t => t.trim()).filter(Boolean), theme), STACK_TTL);
      }
      case '/icons': {
        return new Response(renderIconsGallery(url.origin, theme), {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      case '/icon': {
        const name = params.get('name') ?? '';
        if (!name) return new Response('Missing param: name', { status: 400 });
        const color = normalizeHex(params.get('color'), theme.primary);
        const _op = parseFloat(params.get('opacity') ?? '');
        const opacity = Number.isNaN(_op) ? 0.2 : _op;
        const svg = renderIcon(name, color, parseInt(params.get('size') ?? '', 10) || 16, params.get('circle') === '1', opacity);
        if (!svg) return new Response(`Unknown icon: ${name}`, { status: 404 });
        return svgResponse(svg, STACK_TTL);
      }
      case '/bust-cache': {
        if (params.get('token') !== env.CACHE_BUST_TOKEN) {
          return new Response('Unauthorized', { status: 401 });
        }
        await Promise.all(CACHE_KEYS.map(k => env.KV.delete(k)));
        const langVariants = await env.KV.list({ prefix: 'langs:' });
        await Promise.all(langVariants.keys.map(k => env.KV.delete(k.name)));
        return new Response('Cache cleared', { status: 200 });
      }
      default:
        return new Response(JSON.stringify({
          endpoints: ['/langs', '/stats', '/streak', '/repos', '/contrib', '/trophies', '/stack', '/profile', '/icon', '/icons'],
          usage: {
            theme: 'All endpoints accept ?primary=0d87cd&bg=030620&text=e5ecf6&radius=10',
            langs: '/langs?exclude_repo=old-project,legacy-app',
            stack: '/stack?techs=Laravel,Vue,TypeScript',
            icon: '/icon?name=bolt&color=0d87cd&size=20',
            icons: '/icons — full icons gallery',
            cache: '/bust-cache?token=YOUR_TOKEN',
          },
        }, null, 2), {
          // Unknown path: 404 with the endpoint list, not a 200 any URL could be indexed as.
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
    }
  } catch (err: any) {
    return new Response(`Error: ${err.message}`, { status: 500 });
  }
}
