const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const SEARCH_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const SEARCH_CACHE_MAX = 200;

const searchCache = new Map();

/**
 * Extracts an 11-character YouTube video ID from almost any YouTube URL format,
 * raw ID, or shared text containing a YouTube URL.
 */
function extractVideoId(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  if (VIDEO_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  // Extract first URL-like substring if user pasted title + URL from mobile share sheet
  const urlMatch = trimmed.match(/https?:\/\/[^\s]+/i);
  const candidate = urlMatch ? urlMatch[0] : trimmed;

  try {
    const normalized = /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`;
    const url = new URL(normalized);
    const host = url.hostname.replace(/^www\./i, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      return id && VIDEO_ID_REGEX.test(id) ? id : null;
    }

    if (
      host === 'youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com' ||
      host === 'youtube-nocookie.com'
    ) {
      const vParam = url.searchParams.get('v');
      if (vParam && VIDEO_ID_REGEX.test(vParam)) {
        return vParam;
      }

      const segments = url.pathname.split('/').filter(Boolean);
      if (segments.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segments[0])) {
        const id = segments[1];
        return id && VIDEO_ID_REGEX.test(id) ? id : null;
      }
    }
  } catch {
    const fallback = trimmed.match(
      /(?:youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/
    );
    if (fallback) return fallback[1];
  }

  return null;
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/');
}

function formatIsoDuration(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return '';
  const hrs = Number(match[1] || 0);
  const mins = Number(match[2] || 0);
  const secs = Number(match[3] || 0);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

/**
 * Fetches title, channel name, and thumbnail using YouTube's public oEmbed endpoint
 * (no API key required, 0 API quota), with graceful fallback.
 */
async function fetchVideoMetadata(videoId) {
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const defaultThumbnail = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`;
    const response = await fetch(oembedUrl, {
      signal: AbortSignal.timeout(5000),
      headers: {
        'User-Agent': 'yt-queue-jukebox/1.0',
      },
    });

    if (!response.ok) {
      throw new Error(`oEmbed status ${response.status}`);
    }

    const data = await response.json();
    return {
      videoId,
      title: (data.title || `YouTube Video (${videoId})`).trim(),
      author: (data.author_name || 'YouTube').trim(),
      thumbnail: data.thumbnail_url || defaultThumbnail,
      url: canonicalUrl,
    };
  } catch {
    return {
      videoId,
      title: `YouTube Video (${videoId})`,
      author: 'YouTube',
      thumbnail: defaultThumbnail,
      url: canonicalUrl,
    };
  }
}

async function searchViaYouTubeApi(query, { musicOnly = true, limit = 8 } = {}) {
  const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('YOUTUBE_API_KEY not configured');
  }

  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: String(Math.min(Math.max(limit, 1), 15)),
    q: query,
    key: apiKey,
  });

  if (musicOnly) {
    params.set('videoCategoryId', '10'); // Official YouTube Music category
  }

  const searchRes = await fetch(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
    signal: AbortSignal.timeout(7000),
  });

  if (!searchRes.ok) {
    const errText = await searchRes.text().catch(() => '');
    throw new Error(`YouTube API search failed (${searchRes.status}): ${errText.slice(0, 200)}`);
  }

  const data = await searchRes.json();
  const items = Array.isArray(data.items) ? data.items : [];
  const videoIds = items.map((it) => it?.id?.videoId).filter(Boolean);

  // Fetch exact durations (1 quota unit total for all returned IDs)
  const durationMap = new Map();
  if (videoIds.length > 0) {
    try {
      const detailParams = new URLSearchParams({
        part: 'contentDetails',
        id: videoIds.join(','),
        key: apiKey,
      });
      const detailRes = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?${detailParams.toString()}`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (detailRes.ok) {
        const detailData = await detailRes.json();
        for (const v of detailData.items || []) {
          if (v?.id && v?.contentDetails?.duration) {
            durationMap.set(v.id, formatIsoDuration(v.contentDetails.duration));
          }
        }
      }
    } catch {
      // Duration is optional; ignore failure
    }
  }

  return items
    .map((it) => {
      const videoId = it?.id?.videoId;
      if (!videoId) return null;
      const sn = it.snippet || {};
      const thumb =
        sn.thumbnails?.medium?.url ||
        sn.thumbnails?.high?.url ||
        sn.thumbnails?.default?.url ||
        `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      return {
        videoId,
        title: decodeHtmlEntities(sn.title || `YouTube Video (${videoId})`).trim(),
        author: decodeHtmlEntities(sn.channelTitle || 'YouTube').trim(),
        thumbnail: thumb,
        duration: durationMap.get(videoId) || '',
        url: `https://www.youtube.com/watch?v=${videoId}`,
      };
    })
    .filter(Boolean);
}

async function searchViaFallback(query, { musicOnly = true, limit = 8 } = {}) {
  const yts = require('yt-search');
  const q = musicOnly && !/\b(music|song|audio|lyrics|lirik|official)\b/i.test(query)
    ? `${query} music`
    : query;
  const res = await yts(q);
  const videos = Array.isArray(res?.videos) ? res.videos.slice(0, limit) : [];

  return videos
    .map((v) => {
      const videoId = v.videoId;
      if (!videoId) return null;
      return {
        videoId,
        title: (v.title || `YouTube Video (${videoId})`).trim(),
        author: (v.author?.name || 'YouTube').trim(),
        thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        duration: v.timestamp || '',
        url: `https://www.youtube.com/watch?v=${videoId}`,
      };
    })
    .filter(Boolean);
}

function getCachedSearch(key) {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > SEARCH_CACHE_TTL_MS) {
    searchCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedSearch(key, value) {
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) searchCache.delete(oldestKey);
  }
  searchCache.set(key, { ...value, ts: Date.now() });
}

/**
 * Hybrid YouTube search:
 * 1) Uses official YouTube Data API v3 when YOUTUBE_API_KEY is set (embeddable filter + Music category)
 * 2) Automatically falls back to yt-search if API key is missing or quota is exhausted
 * 3) Caches results in memory for 30 minutes to save quota
 */
async function searchYouTube(rawQuery, { musicOnly = true, limit = 8 } = {}) {
  const query = String(rawQuery || '').trim().slice(0, 120);
  if (query.length < 2) {
    return { source: 'none', cached: false, results: [] };
  }

  const cacheKey = `${query.toLowerCase()}::${musicOnly ? 'music' : 'all'}::${limit}`;
  const cached = getCachedSearch(cacheKey);
  if (cached) {
    return { source: cached.source, cached: true, results: cached.results };
  }

  const hasApiKey = Boolean((process.env.YOUTUBE_API_KEY || '').trim());
  if (hasApiKey) {
    try {
      const results = await searchViaYouTubeApi(query, { musicOnly, limit });
      setCachedSearch(cacheKey, { source: 'youtube-api', results });
      return { source: 'youtube-api', cached: false, results };
    } catch (err) {
      console.warn('[YouTube Search] API error, falling back to yt-search:', err.message);
    }
  }

  const results = await searchViaFallback(query, { musicOnly, limit });
  setCachedSearch(cacheKey, { source: 'yt-search', results });
  return { source: 'yt-search', cached: false, results };
}

module.exports = {
  extractVideoId,
  fetchVideoMetadata,
  searchYouTube,
};
