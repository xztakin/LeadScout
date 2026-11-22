/**
 * Approximate coordinates for Utah places, so "is this inside the service radius?" is computed
 * rather than guessed by the AI (which misjudges distances). Straight-line distance; roads are
 * longer. Add places here as they come up.
 */
const PLACES: Record<string, [number, number]> = {
  // Utah County
  "american fork": [40.38, -111.8], lehi: [40.39, -111.85], orem: [40.3, -111.69], provo: [40.23, -111.66],
  "pleasant grove": [40.36, -111.74], lindon: [40.34, -111.72], "saratoga springs": [40.35, -111.9],
  "eagle mountain": [40.31, -112.01], highland: [40.43, -111.79], alpine: [40.45, -111.78], "cedar hills": [40.41, -111.76],
  vineyard: [40.3, -111.75], springville: [40.17, -111.61], "spanish fork": [40.11, -111.65], mapleton: [40.13, -111.58],
  salem: [40.05, -111.67], payson: [40.04, -111.73], santaquin: [39.98, -111.79], "utah county": [40.25, -111.7],
  "utah valley": [40.25, -111.7],
  // Salt Lake County
  "salt lake city": [40.76, -111.89], slc: [40.76, -111.89], "salt lake": [40.76, -111.89], "salt lake county": [40.66, -111.92],
  draper: [40.52, -111.86], sandy: [40.57, -111.86], "west jordan": [40.61, -111.94], "south jordan": [40.56, -111.93],
  riverton: [40.52, -111.94], herriman: [40.51, -112.03], bluffdale: [40.49, -111.94], murray: [40.67, -111.89],
  midvale: [40.61, -111.9], taylorsville: [40.67, -111.94], "west valley city": [40.69, -112.0], "west valley": [40.69, -112.0],
  millcreek: [40.69, -111.86], holladay: [40.67, -111.82], "cottonwood heights": [40.62, -111.81],
  "south salt lake": [40.72, -111.89], magna: [40.71, -112.1], kearns: [40.66, -111.99],
  // Davis / Weber / Box Elder / Cache / Morgan
  bountiful: [40.89, -111.88], centerville: [40.92, -111.87], farmington: [40.98, -111.89], kaysville: [41.04, -111.94],
  layton: [41.06, -111.97], clearfield: [41.11, -112.03], syracuse: [41.09, -112.06], "davis county": [41.0, -111.92],
  roy: [41.16, -112.03], ogden: [41.22, -111.97], hooper: [41.16, -112.12], "north ogden": [41.31, -111.96],
  "weber county": [41.25, -111.95], "brigham city": [41.51, -112.02], tremonton: [41.71, -112.17], logan: [41.74, -111.83],
  smithfield: [41.84, -111.83], "cache valley": [41.75, -111.83], "cache county": [41.75, -111.83], morgan: [41.04, -111.68],
  // Tooele / Summit / Wasatch
  tooele: [40.53, -112.3], grantsville: [40.6, -112.46], "park city": [40.65, -111.5], "heber city": [40.51, -111.41],
  heber: [40.51, -111.41], midway: [40.51, -111.47], kamas: [40.64, -111.28], coalville: [40.92, -111.4],
  "summit county": [40.75, -111.4], "wasatch county": [40.5, -111.4],
  // Central Utah
  nephi: [39.71, -111.84], eureka: [39.95, -112.12], price: [39.6, -110.81], manti: [39.27, -111.64], ephraim: [39.36, -111.59],
  "mount pleasant": [39.55, -111.46], sanpete: [39.37, -111.58], "sanpete county": [39.37, -111.58], richfield: [38.77, -112.08],
  salina: [38.96, -111.86], sevier: [38.77, -112.08], "sevier county": [38.77, -112.08], fillmore: [38.97, -112.32],
  delta: [39.35, -112.58], torrey: [38.3, -111.42],
  // Southern Utah
  beaver: [38.28, -112.64], "cedar city": [37.68, -113.06], "st. george": [37.1, -113.58], "st george": [37.1, -113.58],
  "saint george": [37.1, -113.58], hurricane: [37.18, -113.29], kanab: [37.05, -112.53], panguitch: [37.82, -112.44],
  "bryce canyon": [37.59, -112.19], "zion": [37.2, -112.99], moab: [38.57, -109.55], "green river": [38.99, -110.16],
  monticello: [37.87, -109.34], blanding: [37.62, -109.48],
  // Uinta Basin
  vernal: [40.46, -109.53], roosevelt: [40.3, -109.99], duchesne: [40.16, -110.4],
  // More towns (added after leads in unlisted towns were judged "in the area" by guesswork)
  // Utah County / Salt Lake / Davis / Weber / Cache
  "elk ridge": [40.01, -111.68], "woodland hills": [40.0, -111.65], "lake shore": [40.12, -111.71], goshen: [39.95, -111.9],
  "sugar house": [40.72, -111.86], daybreak: [40.53, -111.98], "north salt lake": [40.85, -111.91], "woods cross": [40.87, -111.89],
  "west bountiful": [40.89, -111.9], "fruit heights": [41.03, -111.9], "west point": [41.12, -112.08], "south weber": [41.13, -111.93],
  "washington terrace": [41.18, -111.98], riverdale: [41.18, -112.0], "south ogden": [41.19, -111.97], "west haven": [41.2, -112.05],
  "plain city": [41.3, -112.09], "pleasant view": [41.32, -111.99], harrisville: [41.28, -112.0], willard: [41.41, -112.04],
  eden: [41.3, -111.82], huntsville: [41.26, -111.77], "ogden valley": [41.28, -111.8], hyrum: [41.63, -111.85],
  "north logan": [41.77, -111.8], providence: [41.71, -111.82], "garden city": [41.95, -111.39], "bear lake": [41.95, -111.33],
  // Tooele / Summit / Wasatch
  erda: [40.6, -112.3], "stansbury park": [40.64, -112.3], "lake point": [40.68, -112.27], wendover: [40.74, -114.04],
  "big cottonwood canyon": [40.63, -111.7], "little cottonwood canyon": [40.57, -111.72], "millcreek canyon": [40.69, -111.75],
  "provo canyon": [40.33, -111.6], "american fork canyon": [40.44, -111.7], "emigration canyon": [40.77, -111.75], brighton: [40.6, -111.58],
  "tibble fork": [40.48, -111.64], "solitude": [40.62, -111.59], "alta": [40.59, -111.64],
    "deer valley": [40.63, -111.48], "kimball junction": [40.72, -111.54], sundance: [40.39, -111.58], snowbird: [40.58, -111.66],
  "jordanelle": [40.6, -111.42], "francis": [40.61, -111.28], oakley: [40.71, -111.3],
  // Central / Carbon / Emery
  helper: [39.68, -110.85], wellington: [39.54, -110.73], huntington: [39.33, -110.96], "castle dale": [39.21, -111.02],
  ferron: [39.09, -111.13], gunnison: [39.16, -111.82], monroe: [38.63, -112.12], loa: [38.4, -111.64], bicknell: [38.34, -111.55],
  "capitol reef": [38.29, -111.26], hanksville: [38.37, -110.71], milford: [38.4, -113.01],
  // Southern Utah
  toquerville: [37.25, -113.28], "la verkin": [37.2, -113.27], laverkin: [37.2, -113.27], leeds: [37.24, -113.36],
  "washington city": [37.13, -113.51], ivins: [37.17, -113.68], "santa clara": [37.13, -113.65], springdale: [37.19, -112.99],
  "new harmony": [37.48, -113.31], enterprise: [37.57, -113.72], parowan: [37.84, -112.83], "brian head": [37.69, -112.85],
  orderville: [37.28, -112.64], tropic: [37.62, -112.08], escalante: [37.77, -111.6], "lake powell": [37.07, -111.24],
  "big water": [37.08, -111.66], bluff: [37.28, -109.55], "mexican hat": [37.15, -109.86], canyonlands: [38.2, -109.93],
  "southern utah": [37.4, -113.2],
  // Just outside Utah
  "grand junction": [39.07, -108.55], evanston: [41.27, -110.96], mesquite: [36.8, -114.07],
  burley: [42.54, -113.79], "twin falls": [42.56, -114.46], pocatello: [42.87, -112.45], preston: [42.1, -111.88],
};

const KEYS = Object.keys(PLACES).sort((a, b) => b.length - a.length); // longest first ("west valley city" before "west valley")

function normalize(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z.\s]/g, " ").replace(/\s+/g, " ").trim()} `;
}

/** Coordinates of the first known place named in `text` ("near Hooper, UT" → Hooper), else null. */
export function findPlace(text: string | null | undefined): { name: string; coords: [number, number] } | null {
  if (!text) return null;
  const haystack = normalize(text);
  for (const key of KEYS) {
    if (haystack.includes(` ${key} `)) return { name: key, coords: PLACES[key] };
  }
  return null;
}

function haversineMiles([lat1, lon1]: [number, number], [lat2, lon2]: [number, number]): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a =
    Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
}

/** Straight-line miles between two place descriptions, or null if either isn't a known place. */
export function milesBetween(from: string | null | undefined, to: string | null | undefined): number | null {
  const a = findPlace(from);
  const b = findPlace(to);
  return a && b ? haversineMiles(a.coords, b.coords) : null;
}
