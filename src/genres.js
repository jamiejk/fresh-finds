'use strict';

/**
 * TMDB genre IDs differ for movie vs TV. Stremio catalog extras use friendly names.
 */

// Shared-ish labels shown in the manifest extra options
const GENRE_OPTIONS = [
    '',
    'Action',
    'Comedy',
    'Drama',
    'Horror',
    'Sci-Fi',
    'Thriller',
    'Animation',
    'Documentary',
    'Crime',
    'Romance',
];

/** @type {Record<string, string>} movie genre name → TMDB id */
const MOVIE_GENRES = {
    Action: '28',
    Adventure: '12',
    Animation: '16',
    Comedy: '35',
    Crime: '80',
    Documentary: '99',
    Drama: '18',
    Family: '10751',
    Fantasy: '14',
    History: '36',
    Horror: '27',
    Music: '10402',
    Mystery: '9648',
    Romance: '10749',
    'Science Fiction': '878',
    'Sci-Fi': '878',
    Thriller: '53',
    War: '10752',
    Western: '37',
};

/** @type {Record<string, string>} TV genre name → TMDB id */
const TV_GENRES = {
    Action: '10759', // Action & Adventure
    'Action & Adventure': '10759',
    Adventure: '10759',
    Animation: '16',
    Comedy: '35',
    Crime: '80',
    Documentary: '99',
    Drama: '18',
    Family: '10751',
    Kids: '10762',
    Mystery: '9648',
    News: '10763',
    Reality: '10764',
    'Sci-Fi & Fantasy': '10765',
    'Sci-Fi': '10765',
    Fantasy: '10765',
    Soap: '10766',
    Talk: '10767',
    'War & Politics': '10768',
    War: '10768',
    Western: '37',
    // TV has no dedicated Horror id — Mystery is the closest discover filter
    Horror: '9648',
    Thriller: '9648',
    Romance: '10749', // may be sparse on TV discover
};

/**
 * @param {'movie'|'tv'|'series'} type
 * @param {string|undefined|null} genreName - from Stremio extra.genre
 * @returns {string} TMDB with_genres id or ''
 */
function genreIdFor(type, genreName) {
    if (!genreName || genreName === 'All' || genreName === '') return '';
    const name = String(genreName).trim();
    const isTv = type === 'tv' || type === 'series';
    const map = isTv ? TV_GENRES : MOVIE_GENRES;
    return map[name] || '';
}

/**
 * Loose match: does meta/details genres include the requested label?
 * Used as a post-filter (especially TVMaze rows and fuzzy TV horror).
 */
function matchesGenreLabel(genreNames, wanted) {
    if (!wanted) return true;
    const list = (genreNames || []).map((g) => String(g).toLowerCase());
    if (!list.length) return false;
    const w = String(wanted).toLowerCase();

    const aliases = {
        'sci-fi': ['sci-fi', 'science fiction', 'sci-fi & fantasy', 'fantasy'],
        action: ['action', 'action & adventure', 'adventure'],
        horror: ['horror', 'mystery', 'thriller'],
        thriller: ['thriller', 'mystery', 'crime'],
    };

    if (list.some((g) => g === w || g.includes(w) || w.includes(g))) return true;
    const al = aliases[w];
    if (al) return list.some((g) => al.some((a) => g.includes(a)));
    return false;
}

module.exports = {
    GENRE_OPTIONS,
    MOVIE_GENRES,
    TV_GENRES,
    genreIdFor,
    matchesGenreLabel,
};
