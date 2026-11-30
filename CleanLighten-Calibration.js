// ----------------------------------------------------------------------------
// CleanLighten-Calibration.js - pure numeric code for the calibration of the
// raw CFA data before demosaicing (dark subtraction and WBPP-like cosmetic
// correction), shared by the script and the node tests.
// ----------------------------------------------------------------------------

const CL_PEDESTAL_ROW_STRIDE = 4;       // the pedestal is measured on every 4th row

const CL_PEDESTAL_QUANTILE = 0.001;     // at most about 0.1% of the pixels fall below 0 after the dark
const CL_PEDESTAL_STEP = 1 / 65535;     // the pedestal is a whole number of 16-bit steps
const CL_MAX_PEDESTAL = 0.05;
const CL_BAYER_PATTERNS = [ "RGGB", "BGGR", "GRBG", "GBRG" ];

/** light - dark + pedestal as a new array, clipped at 0 (non-finite values become 0). */
function clSubtractDark( light, dark, pedestal )
{
   if ( light.length !== dark.length )
      throw new Error( "The dark does not have the size of the frame." );
   const out = new Float32Array( light.length );
   for ( let i = 0; i < light.length; ++i )
   {
      const v = light[ i ] - dark[ i ] + pedestal;
      out[ i ] = ( v > 0 ) ? v : 0;   // NaN fails the comparison too
   }
   return out;
}

/**
 * Pedestal that keeps the dark-subtracted noise of a frame above 0 (like WBPP's
 * automatic pedestal): the negative CL_PEDESTAL_QUANTILE of light - dark on
 * every 4th row, rounded up to whole 16-bit steps; 0 when nothing goes negative.
 */
function clAutoPedestal( light, dark, w, h )
{
   const diffs = [];
   for ( let y = 0; y < h; y += CL_PEDESTAL_ROW_STRIDE )
      for ( let x = 0; x < w; ++x )
      {
         const d = light[ y * w + x ] - dark[ y * w + x ];
         if ( isFinite( d ) )
            diffs.push( d );
      }
   if ( diffs.length === 0 )
      return 0;
   const sorted = Float64Array.from( diffs ).sort();
   const low = sorted[ Math.floor( CL_PEDESTAL_QUANTILE * ( sorted.length - 1 ) ) ];
   if ( !( low < 0 ) )
      return 0;
   return Math.min( CL_MAX_PEDESTAL, Math.ceil( -low / CL_PEDESTAL_STEP - 1e-9 ) * CL_PEDESTAL_STEP );
}

/** One of the four Bayer patterns from a property or FITS keyword value, or "" (not a Bayer CFA). */
function clCfaPattern( value )
{
   const text = String( value === undefined || value === null ? "" : value ).replace( /'/g, "" ).trim().toUpperCase();
   return ( CL_BAYER_PATTERNS.indexOf( text ) >= 0 ) ? text : "";
}
// ----------------------------------------------------------------------------
// Cosmetic correction of single photosites (after the dark, before demosaicing)
//
// Cold photosites are corrected too: a hot pixel of the dark that is cooler in
// a frame is over-subtracted, which leaves a black hole when it sits on a
// firefly (on the dark sky it is clipped at 0 and stays below the threshold).
//
// A master dark never matches every frame exactly: a hot pixel that is a
// little hotter in a frame than in the dark (a warmer sensor) stays, and it
// stays in every frame after it, so the neighbouring-frame test keeps it as a
// "persistent object". WBPP removes these residuals in ImageCalibration (high
// cosmetic correction, 10 sigma) by replacing them with the median of their
// same-colour neighbours. Real light always reaches the adjacent photosites of
// the other colours too (lens PSF), so a pixel is only corrected when those
// stay dark: an in-focus firefly point is never touched.
// ----------------------------------------------------------------------------

const CL_COSMETIC_SIGMAS = 10;          // like WBPP's ImageCalibration (cosmeticHighSigma = 10)
const CL_COSMETIC_ISOLATION = 0.05;     // light reaches the adjacent photosites with more than 5% of the peak
const CL_COSMETIC_NOISE_SIGMAS = 3;     // ... plus their noise
const CL_COSMETIC_MAX_SPILL_SIGMAS = 3; // the 5% never exceeds 3 sigma: a bright hit spilling into its neighbours is left whole
const CL_COSMETIC_STEP = 2;             // same-colour neighbours of a Bayer CFA are 2 photosites away
const CL_COSMETIC_SAMPLES = 500000;     // the noise is measured on about 500,000 photosites (an odd stride: all 4 CFA phases)

/** Upper median of the 8 same-colour neighbours of the interior photosite i. scratch is overwritten. */
function clSameColourMedian( plane, w, i, scratch )
{
   const s = CL_COSMETIC_STEP, r = s * w;
   scratch[ 0 ] = plane[ i - r - s ]; scratch[ 1 ] = plane[ i - r ]; scratch[ 2 ] = plane[ i - r + s ];
   scratch[ 3 ] = plane[ i - s ];                                     scratch[ 4 ] = plane[ i + s ];
   scratch[ 5 ] = plane[ i + r - s ]; scratch[ 6 ] = plane[ i + r ]; scratch[ 7 ] = plane[ i + r + s ];
   scratch.sort();
   return scratch[ 4 ];
}

/** Robust noise (sigma) of each of the 4 CFA phases: MAD of pixel - same-colour median. */
function clCfaPhaseNoise( plane, w, h, scratch )
{
   const m = CL_COSMETIC_STEP, b = 2 * m;
   const residuals = [ [], [], [], [] ];
   const stride = Math.max( 1, Math.floor( Math.sqrt( w * h / CL_COSMETIC_SAMPLES ) ) ) | 1;
   for ( let y = b; y < h - b; y += stride )
      for ( let x = b; x < w - b; x += stride )
      {
         const i = y * w + x;
         residuals[ ( y % 2 ) * 2 + ( x % 2 ) ].push( plane[ i ] - clSameColourMedian( plane, w, i, scratch ) );
      }
   return residuals.map( r =>
   {
      if ( r.length === 0 )
         return Infinity;
      const sorted = Float64Array.from( r ).sort(), mid = sorted[ sorted.length >> 1 ];
      const dev = Float64Array.from( sorted, v => Math.abs( v - mid ) ).sort();
      return Math.max( 1.4826 * dev[ dev.length >> 1 ], 1e-6 );
   } );
}

/**
 * Replaces isolated hot photosites of a dark-subtracted Bayer CFA plane by the
 * median of their same-colour neighbours (a 2-photosite border is left as it is).
 * @returns {{plane: Float32Array, corrected: number}} a new plane and the number of corrected photosites
 */
function clCosmeticCfa( plane, w, h )
{
   const scratch = new Float64Array( 8 );
   const noise = clCfaPhaseNoise( plane, w, h, scratch );
   const out = Float32Array.from( plane );
   const b = CL_COSMETIC_STEP, s = CL_COSMETIC_STEP, r = s * w;
   const limits = noise.map( sigma => CL_COSMETIC_SIGMAS * sigma );
   let corrected = 0;
   for ( let y = b; y < h - b; ++y )
   {
      const evenLimit = limits[ ( y % 2 ) * 2 ], oddLimit = limits[ ( y % 2 ) * 2 + 1 ];
      for ( let x = b, i = y * w + b; x < w - b; ++x, ++i )
      {
         const v = plane[ i ], limit = ( x & 1 ) ? oddLimit : evenLimit;
         // cheap bound first (no allocation, almost every photosite stops here):
         // the median is never outside the range of the 8 same-colour neighbours
         let min = plane[ i - r - s ], max = min, n;
         n = plane[ i - r ];     if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i - r + s ]; if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i - s ];     if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i + s ];     if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i + r - s ]; if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i + r ];     if ( n < min ) min = n; else if ( n > max ) max = n;
         n = plane[ i + r + s ]; if ( n < min ) min = n; else if ( n > max ) max = n;
         if ( !( v - min > limit ) && !( max - v > limit ) )
            continue;
         const median = clSameColourMedian( plane, w, i, scratch ), excess = v - median;
         if ( !( Math.abs( excess ) > limit ) || !clIsIsolated( plane, w, h, x, y, excess, noise, scratch ) )
            continue;
         out[ i ] = median;
         ++corrected;
      }
   }
   return { plane: out, corrected: corrected };
}

/**
 * True when none of the 8 adjacent photosites follows the photosite: for a hot
 * one, none carries light (excess below 5% of its excess, at most 3 sigma, plus
 * 3 sigma: correcting only the brightest photosite of a cosmic ray would leave
 * a warm-looking remnant that passes for a firefly); for a cold one
 * (over-subtracted by the dark), none is dark the same way.
 */
function clIsIsolated( plane, w, h, x, y, excess, noise, scratch )
{
   const b = CL_COSMETIC_STEP;
   for ( let dy = -1; dy <= 1; ++dy )
      for ( let dx = -1; dx <= 1; ++dx )
      {
         const ax = x + dx, ay = y + dy;
         if ( ( dx === 0 && dy === 0 ) || ax < b || ay < b || ax >= w - b || ay >= h - b )
            continue;
         const j = ay * w + ax;
         const sigma = noise[ ( ay % 2 ) * 2 + ( ax % 2 ) ];
         const limit = Math.min( CL_COSMETIC_ISOLATION * Math.abs( excess ), CL_COSMETIC_MAX_SPILL_SIGMAS * sigma ) + CL_COSMETIC_NOISE_SIGMAS * sigma;
         if ( Math.sign( excess ) * ( plane[ j ] - clSameColourMedian( plane, w, j, scratch ) ) > limit )
            return false;
      }
   return true;
}

if ( typeof module !== "undefined" && module.exports )
   module.exports = { clSubtractDark, clAutoPedestal, clCfaPattern, clCosmeticCfa };
