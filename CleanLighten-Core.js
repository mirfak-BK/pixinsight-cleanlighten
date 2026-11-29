// ----------------------------------------------------------------------------
// CleanLighten-Core.js - pure numeric code (no PixInsight objects), shared by
// the script and the node tests.
//
// A lighten (maximum) composite keeps the brightest value of every pixel, so
// every cosmic-ray hit of every frame and every hot pixel ends up in the
// result. Temporal rejection (sigma clipping) cannot be used: a firefly flash
// or a meteor is also present in one frame only. Defects are told apart by
// their shape instead:
//
//   cosmic ray   one frame, sharp (much brighter than its ring of neighbours),
//                small (a few pixels), nothing similar nearby in the
//                previous or next frame
//   hot pixel    sharp and small, at the same position in most frames
//   firefly      one frame, but elongated (large area), round at half maximum,
//                or an in-focus point in a warm colour (defects are one colour
//                or white after demosaicing)
//   star         soft (PSF) and present in the neighbouring frames within a
//                few pixels (it drifts slowly)
//
// Rejected pixels do not take part in the maximum; pixels rejected in every
// frame (hot pixels) are filled from the composite around them.
// ----------------------------------------------------------------------------

const CL_MAD_TO_SIGMA = 1.4826;
const CL_SIGMA_ROW_STRIDE = 4;          // robust noise estimate on every 4th row
const CL_MAX_SIGMA_SAMPLES = 250000;
const CL_MIN_SIGMA = 1e-6;
const CL_LOW_SIGMAS = 2.5;              // extent of a defect: pixels above background + 2.5 sigma
const CL_PEAK_FRACTION = 0.3;           // a neighbouring-frame object must reach 30% of the peak
const CL_FILL_MAX_DISTANCE = 16;
const CL_MAX_COUNT = 65535;
const CL_DEFECT_SIZES = [ 1, 3, 5 ];    // pixels across: raw/mono, demosaiced, strongly blurred
const CL_DEFAULT_MAX_AREA = [ 8, 20, 40 ];
const CL_MAX_HALF_WIDTH = [ 1.0, 1.5, 2.5 ];   // at half the peak a defect is a point or a thin line
                                               // (area <= width x length); a firefly dot is round
const CL_MAX_POINT_AREA = [ 1, 2, 4 ];         // a point at half maximum (where single-photosite hits live)
// Colour of a small object, from the channel excesses summed over the (2r+1)^2 box around its peak
// (demosaicing whitens the centre of a single-photosite hit; its colour is in the pixels around it):
const CL_MIN_COLOUR_SPREAD = 0.12;             // the two weaker channels nearly equal: a photosite leaking evenly, or white
const CL_MAX_POINT_COLOUR_RATIO = 0.55;        // a point is a defect when one colour dominates (2nd / 1st below this) ...
const CL_MAX_LINE_COLOUR_RATIO = 0.3;          // ... a longer thin line only when it is nearly one colour
const CL_BLUE = 2;                             // a point is kept only in warm light colours: blue the weakest channel
const CL_TAIL_QUANTILE = 0.999;         // noise is also measured from the tail of the differences ...
const CL_TAIL_NORMAL_Z = 3.2905;        // ... where a Gaussian is at 3.29 sigma
const CL_DEFAULTS = {
   defectSize: 3,
   kSigma: 5.0,
   sharpness: 3.0,
   maxArea: 0,                          // 0: default for the defect size
   drift: 3,
   hotPixels: true,
   hotFraction: 0.5,
   hotSampleFrames: 24
};

/** Defect radius (0, 1, 2) for a defect size in pixels (1, 3, 5). */
function clRadiusForSize( size )
{
   const index = CL_DEFECT_SIZES.indexOf( size );
   if ( index < 0 )
      throw new Error( "The defect size must be one of " + CL_DEFECT_SIZES.join( ", " ) + ": " + size );
   return index;
}

/** Maximum defect area in pixels: the given value, or the default for the radius when 0. */
function clMaxArea( radius, maxArea )
{
   return ( maxArea > 0 ) ? maxArea : CL_DEFAULT_MAX_AREA[ radius ];
}

/**
 * Pixel distance for the noise estimate: beyond the spreading of a defect of
 * this radius (demosaicing correlates neighbouring pixels, which would make
 * the noise look smaller than it is).
 */
function clNoiseLag( radius )
{
   return 2 * radius + 1;
}

/** Offsets [dx, dy] of the square ring at Chebyshev distance d. */
function clRingOffsets( d )
{
   const out = [];
   for ( let dy = -d; dy <= d; ++dy )
      for ( let dx = -d; dx <= d; ++dx )
         if ( Math.max( Math.abs( dx ), Math.abs( dy ) ) === d )
            out.push( [ dx, dy ] );
   return out;
}

function clClamp( v, lo, hi )
{
   return ( v < lo ) ? lo : ( ( v > hi ) ? hi : v );
}

/** Upper median of the ring around (x, y), with replicated edges. scratch is overwritten. */
function clRingMedian( plane, w, h, x, y, ring, scratch )
{
   const n = ring.length;
   for ( let k = 0; k < n; ++k )
      scratch[ k ] = plane[ clClamp( y + ring[ k ][ 1 ], 0, h - 1 ) * w + clClamp( x + ring[ k ][ 0 ], 0, w - 1 ) ];
   const s = scratch.subarray( 0, n ).sort();
   return s[ n >> 1 ];
}

/**
 * Robust per-pixel noise (sigma) from differences between pixels `lag` apart
 * (a lag > 1 skips the correlation added by demosaicing). The larger of the
 * median-based and the tail-based estimate is used: dark night frames are
 * clipped at the black level and their noise has a much heavier tail than a
 * Gaussian, so a median-based sigma alone makes thousands of noise spikes per
 * frame look like 5-sigma defects. For Gaussian noise both agree. It is never
 * below half the quantization step, so that 8-bit images are not over-detected.
 */
function clRobustSigma( plane, w, h, lag )
{
   const rows = Math.max( 1, Math.floor( h / CL_SIGMA_ROW_STRIDE ) );
   const perRow = Math.max( 1, Math.floor( ( w - lag ) / 2 ) );
   const step = Math.max( 1, Math.ceil( rows * perRow / CL_MAX_SIGMA_SAMPLES ) );
   const diffs = [];
   let quantum = Infinity;
   for ( let y = 0; y < h; y += CL_SIGMA_ROW_STRIDE )
      for ( let x = 0; x + lag < w; x += 2 * step )
      {
         const a = plane[ y * w + x ], b = plane[ y * w + x + lag ];
         if ( !isFinite( a ) || !isFinite( b ) )
            continue;
         const d = Math.abs( a - b );
         diffs.push( d );
         if ( d > 0 && d < quantum )
            quantum = d;
      }
   if ( diffs.length === 0 )
      return CL_MIN_SIGMA;
   const sorted = Float64Array.from( diffs ).sort();
   const sigma = CL_MAD_TO_SIGMA * sorted[ sorted.length >> 1 ] / Math.SQRT2;
   const tail = sorted[ Math.min( sorted.length - 1, Math.floor( CL_TAIL_QUANTILE * sorted.length ) ) ] / ( CL_TAIL_NORMAL_Z * Math.SQRT2 );
   return Math.max( sigma, tail, isFinite( quantum ) ? quantum / 2 : 0, CL_MIN_SIGMA );
}

/** The plane used for detection: the plane itself, or the per-pixel maximum of the channels. */
function clDetectionPlane( planes )
{
   if ( planes.length === 1 )
      return planes[ 0 ];
   const n = planes[ 0 ].length;
   const out = new Float32Array( n );
   for ( let i = 0; i < n; ++i )
   {
      let m = planes[ 0 ][ i ];
      for ( let c = 1; c < planes.length; ++c )
         if ( planes[ c ][ i ] > m )
            m = planes[ c ][ i ];
      out[ i ] = m;
   }
   return out;
}

/** Maximum of plane over a clamped rectangle, skipping pixels set in `ignore` (may be null). */
function clWindowMax( plane, w, h, x0, y0, x1, y1, ignore )
{
   let m = -Infinity;
   const xa = Math.max( 0, x0 ), xb = Math.min( w - 1, x1 );
   const ya = Math.max( 0, y0 ), yb = Math.min( h - 1, y1 );
   for ( let y = ya; y <= yb; ++y )
      for ( let x = xa; x <= xb; ++x )
      {
         const i = y * w + x;
         if ( ( ignore === null || ignore[ i ] === 0 ) && plane[ i ] > m )
            m = plane[ i ];
      }
   return m;
}

/**
 * True when (x, y) is brighter than the upper median of the ring by more than
 * T, i.e. when more than half of the ring is below v - T. Exits as soon as the
 * answer is known (most pixels are rejected after a few samples).
 */
function clIsPeak( plane, w, h, x, y, ring, ringLinear, d, thr )
{
   const n = ring.length, need = ( n >> 1 ) + 1;
   let below = 0, above = 0;
   const interior = x >= d && y >= d && x < w - d && y < h - d;
   const i = y * w + x;
   for ( let k = 0; k < n; ++k )
   {
      const s = interior ? plane[ i + ringLinear[ k ] ]
                         : plane[ clClamp( y + ring[ k ][ 1 ], 0, h - 1 ) * w + clClamp( x + ring[ k ][ 0 ], 0, w - 1 ) ];
      if ( s < thr )
      {
         if ( ++below >= need )
            return true;
      }
      else if ( ++above > n - need )
         return false;
   }
   return false;
}

const CL_STATE_FREE = 0, CL_STATE_GROWING = 1, CL_STATE_KEPT = 2, CL_STATE_DEFECT = 3;
const CL_NEIGHBOURS_8 = [ [ -1, -1 ], [ 0, -1 ], [ 1, -1 ], [ -1, 0 ], [ 1, 0 ], [ -1, 1 ], [ 0, 1 ], [ 1, 1 ] ];

/**
 * Grows the connected region of pixels above background + low from pixel i.
 * Stops (overflow) when it gets larger than maxArea or touches a kept object.
 */
function clGrowRegion( plane, w, h, i, background, low, maxArea, state, queue )
{
   queue[ 0 ] = i;
   state[ i ] = CL_STATE_GROWING;
   let head = 0, tail = 1, overflow = false, peak = plane[ i ];
   let x0 = i % w, x1 = x0, y0 = ( i - x0 ) / w, y1 = y0;
   while ( head < tail && !overflow )
   {
      const j = queue[ head++ ];
      const jx = j % w, jy = ( j - jx ) / w;
      for ( let k = 0; k < 8; ++k )
      {
         const qx = jx + CL_NEIGHBOURS_8[ k ][ 0 ], qy = jy + CL_NEIGHBOURS_8[ k ][ 1 ];
         if ( qx < 0 || qy < 0 || qx >= w || qy >= h )
            continue;
         const q = qy * w + qx;
         if ( state[ q ] === CL_STATE_GROWING || state[ q ] === CL_STATE_DEFECT || !( plane[ q ] - background > low ) )
            continue;
         if ( state[ q ] === CL_STATE_KEPT || tail >= maxArea )
         {
            overflow = true;   // part of a large or already kept object
            break;
         }
         state[ q ] = CL_STATE_GROWING;
         queue[ tail++ ] = q;
         if ( plane[ q ] > peak ) peak = plane[ q ];
         if ( qx < x0 ) x0 = qx;
         if ( qx > x1 ) x1 = qx;
         if ( qy < y0 ) y0 = qy;
         if ( qy > y1 ) y1 = qy;
      }
   }
   return { area: tail, overflow: overflow, peak: peak, x0: x0, y0: y0, x1: x1, y1: y1 };
}

/**
 * Shape of the part of a region at or above `half`: its pixel count and its
 * length (the larger bounding box side).
 */
function clHalfMaxShape( plane, w, queue, area, half )
{
   let count = 0, x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
   for ( let k = 0; k < area; ++k )
   {
      const q = queue[ k ];
      if ( plane[ q ] < half )
         continue;
      ++count;
      const x = q % w, y = ( q - x ) / w;
      if ( x < x0 ) x0 = x;
      if ( x > x1 ) x1 = x;
      if ( y < y0 ) y0 = y;
      if ( y > y1 ) y1 = y;
   }
   return { count: count, length: Math.max( x1 - x0 + 1, y1 - y0 + 1 ) };
}

/**
 * Excess of each channel over its ring-median background, summed over the
 * (2r+1)^2 box around (x, y) (clamped to the image), in channel order.
 * The sum is taken before clipping at 0, so noise does not bias it.
 */
function clColourExcess( channels, w, h, x, y, r, ring, scratch )
{
   return channels.map( ch =>
   {
      const background = clRingMedian( ch, w, h, x, y, ring, scratch );
      let sum = 0;
      for ( let qy = Math.max( 0, y - r ); qy <= Math.min( h - 1, y + r ); ++qy )
         for ( let qx = Math.max( 0, x - r ); qx <= Math.min( w - 1, x + r ); ++qx )
            sum += ch[ qy * w + qx ] - background;
      return isFinite( sum ) ? Math.max( 0, sum ) : 0;
   } );
}

/**
 * True when the channel excesses (channel order) look like a defect rather than light.
 * Light passes the lens and the Bayer filter as a whole: a yellow-green firefly
 * lights G strongly, R clearly and B least. A defect sits on one photosite, which
 * demosaicing leaks about evenly into the two other channels (as white light
 * would), so its two weaker channels are nearly equal, or one colour dominates.
 * Single-photosite hits are points, so a point is kept only in a clearly warm
 * colour (blue the weakest channel); blue and blue-white points are defects.
 */
function clIsDefectColour( excess, isPoint )
{
   const sorted = excess.slice().sort( ( a, b ) => b - a );
   const [ first, second, third ] = [ sorted[ 0 ], sorted[ 1 ], sorted.length > 2 ? sorted[ 2 ] : 0 ];
   if ( !( first > 0 ) )
      return true;
   if ( ( second - third ) / first < CL_MIN_COLOUR_SPREAD )
      return true;
   if ( isPoint && excess.length > CL_BLUE && excess[ CL_BLUE ] > Math.min( ...excess ) )
      return true;
   return second / first < ( isPoint ? CL_MAX_POINT_COLOUR_RATIO : CL_MAX_LINE_COLOUR_RATIO );
}

/**
 * True when a small region has the shape (and colour) of a defect.
 * At half maximum a cosmic ray or hot pixel is a point or a thin line (area <=
 * width x length); a firefly dot that is larger than a point is round. In
 * colour images the colour decides between a defect and an in-focus firefly
 * point or a firefly in flight (a short dash): see clIsDefectColour.
 */
function clHasDefectShape( plane, w, h, x, y, queue, r, background, o, ring, scratch )
{
   const half = background + 0.5 * ( r.peak - background );
   const shape = clHalfMaxShape( plane, w, queue, r.area, half );
   if ( shape.count > CL_MAX_HALF_WIDTH[ o.radius ] * shape.length )
      return false;
   if ( !o.channels || o.channels.length < 2 )
      return true;
   const excess = clColourExcess( o.channels, w, h, x, y, o.radius, ring, scratch );
   return clIsDefectColour( excess, shape.count <= CL_MAX_POINT_AREA[ o.radius ] );
}

/**
 * Finds cosmic-ray-like defects (sharp, small, isolated in time) in a detection plane.
 * @param {Float32Array} plane      detection plane of the frame
 * @param {object} o                { radius, sigma, kSigma, sharpness, maxArea, drift, channels }
 *                                  channels: the colour planes of the frame (optional, for the colour test)
 * @param {Float32Array[]} neighbours  detection planes of the previous/next frames;
 *                                  empty: every sharp small object is a defect (hot pixel search)
 * @param {Uint8Array|null} ignore  pixels already handled (hot pixels): never a defect core, and
 *                                  skipped when searching the neighbouring frames
 * @returns {{mask: Uint8Array, defects: number, keptLarge: number, keptSoft: number, keptNeighbour: number}}
 */
function clFindDefects( plane, w, h, o, neighbours, ignore )
{
   const inner = clRingOffsets( o.radius + 1 ), outer = clRingOffsets( o.radius + 3 );
   const innerLinear = inner.map( p => p[ 1 ] * w + p[ 0 ] );
   const scratch = new Float64Array( outer.length );
   const state = new Uint8Array( w * h );
   const queue = new Int32Array( o.maxArea + 1 );
   const thr = o.kSigma * o.sigma, low = CL_LOW_SIGMAS * o.sigma;
   const stats = { defects: 0, keptLarge: 0, keptSoft: 0, keptNeighbour: 0 };
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
      {
         const i = y * w + x;
         if ( state[ i ] !== CL_STATE_FREE || ( ignore !== null && ignore[ i ] !== 0 ) || !clIsPeak( plane, w, h, x, y, inner, innerLinear, o.radius + 1, plane[ i ] - thr ) )
            continue;
         const v = plane[ i ];
         const ringLevel = clRingMedian( plane, w, h, x, y, inner, scratch );
         const background = clRingMedian( plane, w, h, x, y, outer, scratch );
         // sharp: the inner ring carries less than 1/sharpness of the peak above the background
         if ( !( ( ringLevel - background ) * o.sharpness < v - background ) )
         {
            ++stats.keptSoft;
            continue;
         }
         const r = clGrowRegion( plane, w, h, i, background, low, o.maxArea, state, queue );
         let mark = CL_STATE_DEFECT;
         if ( r.overflow )
         {
            mark = CL_STATE_KEPT;
            ++stats.keptLarge;
         }
         else if ( !clHasDefectShape( plane, w, h, x, y, queue, r, background, o, outer, scratch ) )
         {
            mark = CL_STATE_KEPT;   // round, or a colourful dash: a firefly
            ++stats.keptSoft;
         }
         else
         {
            const level = background + Math.max( thr, CL_PEAK_FRACTION * ( r.peak - background ) );
            const d = o.drift;
            if ( neighbours.some( np => clWindowMax( np, w, h, r.x0 - d, r.y0 - d, r.x1 + d, r.y1 + d, ignore ) > level ) )
            {
               mark = CL_STATE_KEPT;
               ++stats.keptNeighbour;
            }
            else
               ++stats.defects;
         }
         for ( let k = 0; k < r.area; ++k )
            state[ queue[ k ] ] = mark;
      }
   const mask = new Uint8Array( w * h );
   for ( let i = 0; i < mask.length; ++i )
      mask[ i ] = ( state[ i ] === CL_STATE_DEFECT ) ? 1 : 0;
   return { mask: mask, defects: stats.defects, keptLarge: stats.keptLarge, keptSoft: stats.keptSoft, keptNeighbour: stats.keptNeighbour };
}

/** Square dilation of a 0/1 mask by r pixels; returns a new mask. */
function clDilate( mask, w, h, r )
{
   if ( r <= 0 )
      return Uint8Array.from( mask );
   const tmp = new Uint8Array( w * h ), out = new Uint8Array( w * h );
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
         if ( mask[ y * w + x ] )
            for ( let k = Math.max( 0, x - r ); k <= Math.min( w - 1, x + r ); ++k )
               tmp[ y * w + k ] = 1;
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
         if ( tmp[ y * w + x ] )
            for ( let k = Math.max( 0, y - r ); k <= Math.min( h - 1, y + r ); ++k )
               out[ k * w + x ] = 1;
   return out;
}

/** Union of two 0/1 masks (b may be null); returns a new mask. */
function clUnion( a, b )
{
   const out = Uint8Array.from( a );
   if ( b )
      for ( let i = 0; i < out.length; ++i )
         out[ i ] |= b[ i ];
   return out;
}

/** Hot pixel mask: pixels found as defects in at least `fraction` of the sampled frames (and at least 2). */
function clHotMask( counts, samples, fraction )
{
   const limit = Math.max( 2, Math.ceil( fraction * samples ) );
   const mask = new Uint8Array( counts.length );
   for ( let i = 0; i < counts.length; ++i )
      mask[ i ] = ( counts[ i ] >= limit ) ? 1 : 0;
   return mask;
}

/** Number of 8-connected regions in a 0/1 mask. */
function clCountRegions( mask, w, h )
{
   const seen = new Uint8Array( w * h );
   const stack = [];
   let regions = 0;
   for ( let i = 0; i < mask.length; ++i )
   {
      if ( !mask[ i ] || seen[ i ] )
         continue;
      ++regions;
      seen[ i ] = 1;
      stack.push( i );
      while ( stack.length > 0 )
      {
         const j = stack.pop();
         const jx = j % w, jy = ( j - jx ) / w;
         for ( const [ dx, dy ] of CL_NEIGHBOURS_8 )
         {
            const qx = jx + dx, qy = jy + dy, q = qy * w + qx;
            if ( qx >= 0 && qy >= 0 && qx < w && qy < h && mask[ q ] && !seen[ q ] )
            {
               seen[ q ] = 1;
               stack.push( q );
            }
         }
      }
   }
   return regions;
}

/** Evenly spaced frame indices, at most `count` of n. */
function clSampleIndices( n, count )
{
   if ( n <= count )
      return Array.from( { length: n }, ( _, i ) => i );
   return Array.from( { length: count }, ( _, k ) => Math.round( k * ( n - 1 ) / ( count - 1 ) ) );
}

/** An empty maximum accumulator. */
function clCreateStack( w, h, channels )
{
   return {
      width: w, height: h, frames: 0,
      planes: Array.from( { length: channels }, () => new Float32Array( w * h ).fill( -Infinity ) ),
      counts: new Uint16Array( w * h )
   };
}

/**
 * Adds a frame to the maximum, skipping the pixels set in `exclude` (may be null).
 * The accumulator is updated in place: copying full-size planes for every frame
 * would double the memory and time of the whole run.
 */
function clAccumulate( stack, planes, exclude )
{
   if ( planes.length !== stack.planes.length )
      throw new Error( "Channel count mismatch: " + planes.length + " instead of " + stack.planes.length );
   const n = stack.counts.length;
   planes.forEach( ( src, c ) =>
   {
      if ( src.length !== n )
         throw new Error( "Frame size mismatch" );
      const out = stack.planes[ c ];
      for ( let i = 0; i < n; ++i )
         if ( ( exclude === null || exclude[ i ] === 0 ) && src[ i ] > out[ i ] )
            out[ i ] = src[ i ];
   } );
   for ( let i = 0; i < n; ++i )
      if ( ( exclude === null || exclude[ i ] === 0 ) && stack.counts[ i ] < CL_MAX_COUNT )
         ++stack.counts[ i ];
   ++stack.frames;
}

/** Median of composite pixels that received data on the nearest ring around (x, y); NaN when none. */
function clFillValue( plane, counts, w, h, x, y, firstDistance )
{
   for ( let d = firstDistance; d <= CL_FILL_MAX_DISTANCE; ++d )
   {
      const values = [];
      for ( const [ dx, dy ] of clRingOffsets( d ) )
      {
         const qx = x + dx, qy = y + dy;
         if ( qx >= 0 && qy >= 0 && qx < w && qy < h && counts[ qy * w + qx ] > 0 )
            values.push( plane[ qy * w + qx ] );
      }
      if ( values.length > 0 )
         return Float64Array.from( values ).sort()[ values.length >> 1 ];
   }
   return NaN;
}

/**
 * Final composite: copies of the maximum planes where every pixel that never
 * received data (rejected in all frames) is filled from the ring around it.
 * @returns {{planes: Float32Array[], filled: number, rejected: Float32Array}}
 *          rejected: fraction of the frames in which each pixel was rejected
 */
function clFinishStack( stack, radius )
{
   const w = stack.width, h = stack.height, counts = stack.counts;
   let filled = 0;
   const planes = stack.planes.map( src =>
   {
      const out = Float32Array.from( src );
      for ( let i = 0; i < out.length; ++i )
         if ( counts[ i ] === 0 )
         {
            const x = i % w, y = ( i - x ) / w;
            const value = clFillValue( src, counts, w, h, x, y, radius + 1 );
            out[ i ] = isFinite( value ) ? value : 0;
         }
      return out;
   } );
   const rejected = new Float32Array( w * h );
   const frames = Math.max( 1, stack.frames );
   for ( let i = 0; i < counts.length; ++i )
   {
      if ( counts[ i ] === 0 )
         ++filled;
      rejected[ i ] = ( frames - Math.min( counts[ i ], frames ) ) / frames;
   }
   return { planes: planes, filled: filled, rejected: rejected };
}

// ----------------------------------------------------------------------------
// Dark subtraction (on the raw CFA data, before demosaicing)
// ----------------------------------------------------------------------------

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
   for ( let y = 0; y < h; y += CL_SIGMA_ROW_STRIDE )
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

if ( typeof module !== "undefined" && module.exports )
   module.exports = {
      CL_DEFECT_SIZES, CL_DEFAULT_MAX_AREA, CL_MAX_HALF_WIDTH, CL_DEFAULTS, CL_FILL_MAX_DISTANCE,
      clRadiusForSize, clMaxArea, clNoiseLag, clRingOffsets, clRingMedian, clRobustSigma, clDetectionPlane, clWindowMax, clIsPeak,
      clGrowRegion, clHalfMaxShape, clColourExcess, clIsDefectColour, clHasDefectShape, clFindDefects, clDilate, clUnion, clHotMask, clCountRegions, clSampleIndices, clCreateStack, clAccumulate,
      clFillValue, clFinishStack, clSubtractDark, clAutoPedestal, clCfaPattern
   };
