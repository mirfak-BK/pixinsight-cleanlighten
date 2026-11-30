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
const CL_SIGMA_ROW_STRIDE = 4;          // robust noise estimate on every 4th row ...
const CL_NOISE_SAMPLES = 2000000;       // ... and on as many columns as give about 2 million samples
const CL_NOISE_TILE = 256;              // the noise is measured per tile of 256 x 256 pixels
const CL_MIN_TILE_SAMPLES = 50;         // fewer samples (a thin edge tile): the median noise of the tiles
const CL_MIN_TAIL_SAMPLES = 1000;       // a tile with fewer samples is not used for the tail factor
const CL_EDGE_TILE_RATIO = 1.5;         // a tile whose tail is 1.5x the typical one holds scene edges
const CL_TYPICAL_TILE_QUANTILE = 0.25;  // the typical tile: the lower quartile of the tail ratios
const CL_DEEP_TAIL_QUANTILE = 0.99999;  // with enough samples the tail factor comes from the 1-in-100,000 tail ...
const CL_DEEP_TAIL_NORMAL_Z = 4.4172;   // ... where a Gaussian is at 4.42 sigma
const CL_MIN_DEEP_SAMPLES = 200000;
const CL_MAX_TAIL_FACTOR = 4;           // about 2.7 for a camera; more is objects (stars, hits) in the tail, not noise
const CL_MIN_CONTRAST = 0.3;            // on a bright surface a defect stands out by 30% of the surface's brightness
const CL_MIN_SIGMA = 1e-6;
const CL_LOW_SIGMAS = 2.5;              // extent of a defect: pixels above background + 2.5 sigma
const CL_PEAK_FRACTION = 0.3;           // a neighbouring-frame object must reach 30% of the peak
const CL_GROW_FRACTION = 0.1;           // ... and to 10% of the peak: the faint demosaicing halo of a bright hit is not its extent
const CL_FILL_MAX_DISTANCE = 16;
const CL_REPAIR_SAMPLES = 8;            // a repaired pixel is the median of at least 8 unmasked pixels
const CL_MAX_COUNT = 65535;
const CL_DEFECT_SIZES = [ 1, 3, 5 ];    // pixels across: raw/mono, demosaiced, strongly blurred
const CL_DEFAULT_MAX_AREA = [ 8, 20, 40 ];
const CL_MAX_HALF_WIDTH = [ 1.0, 1.5, 2.5 ];   // at half the peak a defect is a point or a thin line
                                               // (area <= width x length); a firefly dot is round
const CL_MAX_POINT_AREA = [ 1, 2, 4 ];         // a point at half maximum (where single-photosite hits live)
const CL_MAX_ROUND_DEFECT_AREA = [ 0, 6, 12 ];  // a round blob up to this area at half maximum is judged by its colour
const CL_TRACK_AREA_FACTOR = 3;                 // a thin line up to 3x the maximum area is judged by the colour of the whole line
// Colour of a small object, from the channel excesses summed over the (2r+1)^2 box around its peak
// (demosaicing whitens the centre of a single-photosite hit; its colour is in the pixels around it):
const CL_MIN_COLOUR_SPREAD = 0.12;             // the two weaker channels nearly equal: a photosite leaking evenly, or white
const CL_MAX_POINT_COLOUR_RATIO = 0.55;        // a point is a defect when one colour dominates (2nd / 1st below this) ...
const CL_MAX_LINE_COLOUR_RATIO = 0.3;          // ... a longer thin line only when it is nearly one colour
const CL_BLUE = 2;                             // points and lines are kept only in warm light colours: blue the weakest channel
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

/** The q quantile (0..1) of a non-empty numeric array (a sorted copy; the input is unchanged). */
function clQuantile( values, q )
{
   const sorted = Float64Array.from( values ).sort();
   return sorted[ Math.min( sorted.length - 1, Math.floor( q * sorted.length ) ) ];
}

/** Upper median of a non-empty numeric array. */
function clMedian( values )
{
   return clQuantile( values, 0.5 );
}

/**
 * Per-tile noise (sigma) from differences between pixels `lag` apart (a lag > 1
 * skips the correlation added by demosaicing).
 *
 * Each tile has its own median-based sigma, so bright parts of the frame
 * (twilight sky, more shot noise) get their own level, and the sharp edges of
 * a scene (tree trunks against the sky) do not raise the noise of the rest.
 * The noise of a camera has a much heavier tail than a Gaussian (residual warm
 * pixels, random telegraph noise, demosaicing; dark frames are also clipped at
 * the black level), so a median-based sigma alone makes thousands of noise
 * spikes per frame look like 5-sigma defects: every tile is scaled by the
 * frame's tail factor, measured on the tiles without scene edges as the
 * 1-in-100,000 tail (99.9% for small images) over the median, which is 1 for
 * Gaussian noise. The noise is never below half the quantization step, so that
 * 8-bit images are not over-detected.
 * The median level of each tile is kept too.
 * @returns {{tile: number, cols: number, rows: number, sigma: Float64Array, level: Float64Array}}
 */
function clNoiseMap( plane, w, h, lag, samples )
{
   const cols = Math.max( 1, Math.ceil( w / CL_NOISE_TILE ) ), rows = Math.max( 1, Math.ceil( h / CL_NOISE_TILE ) );
   const tiles = Array.from( { length: cols * rows }, () => [] );
   const levels = Array.from( { length: cols * rows }, () => [] );
   const columnStride = Math.max( 1, Math.floor( w * h / ( CL_SIGMA_ROW_STRIDE * ( samples || CL_NOISE_SAMPLES ) ) ) );
   let quantum = Infinity;
   for ( let y = 0; y < h; y += CL_SIGMA_ROW_STRIDE )
      for ( let x = 0; x + lag < w; x += columnStride )
      {
         const a = plane[ y * w + x ], b = plane[ y * w + x + lag ];
         if ( !isFinite( a ) || !isFinite( b ) )
            continue;
         const d = Math.abs( a - b ), t = Math.floor( y / CL_NOISE_TILE ) * cols + Math.floor( x / CL_NOISE_TILE );
         tiles[ t ].push( d );
         levels[ t ].push( a );
         if ( d > 0 && d < quantum )
            quantum = d;
      }
   const stats = tiles.map( diffs => ( diffs.length < CL_MIN_TILE_SAMPLES ) ? null : clTileNoise( diffs ) );
   const measured = stats.filter( t => t !== null );
   const tailFactor = clTailFactor( measured );
   const floor = Math.max( isFinite( quantum ) ? quantum / 2 : 0, CL_MIN_SIGMA );
   const typical = ( measured.length > 0 ) ? clMedian( measured.map( t => t.sigma ) ) : 0;
   const sigma = Float64Array.from( stats, t => Math.max( tailFactor * ( ( t !== null && t.sigma > 0 ) ? t.sigma : typical ), floor ) );
   const level = Float64Array.from( levels, l => ( l.length > 0 ) ? clMedian( l ) : 0 );
   return { tile: CL_NOISE_TILE, cols: cols, rows: rows, sigma: sigma, level: level };
}

/** Median-based sigma and 99.9% tail of the pixel differences of one tile. */
function clTileNoise( diffs )
{
   const sorted = Float64Array.from( diffs ).sort();
   const sigma = CL_MAD_TO_SIGMA * sorted[ sorted.length >> 1 ] / Math.SQRT2;
   const tail = ( sorted.length >= CL_MIN_TAIL_SAMPLES )
      ? sorted[ Math.floor( CL_TAIL_QUANTILE * sorted.length ) ] / ( CL_TAIL_NORMAL_Z * Math.SQRT2 ) : NaN;
   return { sigma: sigma, tail: tail, sorted: sorted };
}

/**
 * Tail sigma / median sigma of the pooled differences of the tiles without
 * scene edges (tail ratio at most 1.5x that of the lower-quartile tile, so
 * that up to 3/4 of the frame may be structure), from 1 to CL_MAX_TAIL_FACTOR.
 */
function clTailFactor( tiles )
{
   const usable = tiles.filter( t => t.sigma > 0 && isFinite( t.tail ) );
   if ( usable.length === 0 )
      return 1;
   const typicalRatio = clQuantile( usable.map( t => t.tail / t.sigma ), CL_TYPICAL_TILE_QUANTILE );
   const clean = usable.filter( t => t.tail / t.sigma <= CL_EDGE_TILE_RATIO * typicalRatio );
   const pooled = new Float64Array( clean.reduce( ( n, t ) => n + t.sorted.length, 0 ) );
   let k = 0;
   clean.forEach( t => { pooled.set( t.sorted, k ); k += t.sorted.length; } );
   pooled.sort();
   const sigma = CL_MAD_TO_SIGMA * pooled[ pooled.length >> 1 ] / Math.SQRT2;
   const deep = pooled.length >= CL_MIN_DEEP_SAMPLES;
   const q = deep ? CL_DEEP_TAIL_QUANTILE : CL_TAIL_QUANTILE, z = deep ? CL_DEEP_TAIL_NORMAL_Z : CL_TAIL_NORMAL_Z;
   const tail = pooled[ Math.min( pooled.length - 1, Math.floor( q * pooled.length ) ) ] / ( z * Math.SQRT2 );
   return ( sigma > 0 ) ? Math.min( CL_MAX_TAIL_FACTOR, Math.max( 1, tail / sigma ) ) : 1;
}

/**
 * Noise map for detection on the maximum of the channels: the tile-wise
 * largest noise of the channels. The maximum of 3 channels varies less than
 * one channel, but its upper tail is that of a single channel, so noise
 * measured on the maximum would make thousands of noise peaks look like defects.
 */
function clNoiseMapOf( planes, w, h, lag )
{
   const maps = planes.map( p => clNoiseMap( p, w, h, lag, CL_NOISE_SAMPLES / planes.length ) );
   const largest = key => Float64Array.from( maps[ 0 ][ key ], ( v, t ) => Math.max( ...maps.map( m => m[ key ][ t ] ) ) );
   return { tile: maps[ 0 ].tile, cols: maps[ 0 ].cols, rows: maps[ 0 ].rows, sigma: largest( "sigma" ), level: largest( "level" ) };
}

function clTileIndex( map, x, y )
{
   return Math.min( map.rows - 1, Math.floor( y / map.tile ) ) * map.cols + Math.min( map.cols - 1, Math.floor( x / map.tile ) );
}

/** The noise (sigma) of the tile holding (x, y). */
function clNoiseAt( map, x, y )
{
   return map.sigma[ clTileIndex( map, x, y ) ];
}

/** The median level of the tile holding (x, y). */
function clLevelAt( map, x, y )
{
   return map.level[ clTileIndex( map, x, y ) ];
}

/** How far the rejection of a defect reaches beyond its region: the demosaicing halo of a hit. */
function clMaskGrowth( radius )
{
   return radius + 1;
}

/** The plane used for detection: the plane itself, or the per-pixel maximum of the channels. */
function clDetectionPlane( planes )
{
   if ( planes.length === 1 )
      return planes[ 0 ];
   const n = planes[ 0 ].length;
   const out = new Float32Array( n );
   if ( planes.length === 3 )   // the usual case, without the inner loop
   {
      const [ a, b, c ] = planes;
      for ( let i = 0; i < n; ++i )
      {
         const m = a[ i ] > b[ i ] ? a[ i ] : b[ i ];
         out[ i ] = m > c[ i ] ? m : c[ i ];
      }
      return out;
   }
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

/**
 * True when no 8-neighbour of (x, y) is brighter: a region is always grown and
 * judged from its brightest pixel (its shape, colour and extent are measured
 * around it), never from a bright pixel on its flank found first by the scan.
 */
function clIsLocalMax( plane, w, h, x, y )
{
   const i = y * w + x, v = plane[ i ];
   if ( x > 0 && y > 0 && x < w - 1 && y < h - 1 )   // interior: no bounds checks
      return !( plane[ i - 1 ] > v || plane[ i + 1 ] > v || plane[ i - w ] > v || plane[ i + w ] > v ||
                plane[ i - w - 1 ] > v || plane[ i - w + 1 ] > v || plane[ i + w - 1 ] > v || plane[ i + w + 1 ] > v );
   for ( let dy = -1; dy <= 1; ++dy )
      for ( let dx = -1; dx <= 1; ++dx )
      {
         const qx = x + dx, qy = y + dy;
         if ( qx >= 0 && qy >= 0 && qx < w && qy < h && plane[ qy * w + qx ] > v )
            return false;
      }
   return true;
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
   let head = 0, tail = 1, overflow = false, touchesKept = false, peak = plane[ i ];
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
            touchesKept = state[ q ] === CL_STATE_KEPT;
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
   return { area: tail, overflow: overflow, touchesKept: touchesKept, peak: peak, x0: x0, y0: y0, x1: x1, y1: y1 };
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
 * Points and lines are kept only in warm colours (blue the weakest channel):
 * blue, cyan and blue-white ones are defects; a point must also be clearly warm.
 */
function clIsDefectColour( excess, isPoint )
{
   const sorted = excess.slice().sort( ( a, b ) => b - a );
   const [ first, second, third ] = [ sorted[ 0 ], sorted[ 1 ], sorted.length > 2 ? sorted[ 2 ] : 0 ];
   if ( !( first > 0 ) )
      return true;
   if ( ( second - third ) / first < CL_MIN_COLOUR_SPREAD )
      return true;
   if ( excess.length > CL_BLUE && excess[ CL_BLUE ] > Math.min( ...excess ) )
      return true;   // fireflies are warm: blue is always their weakest colour
   return second / first < ( isPoint ? CL_MAX_POINT_COLOUR_RATIO : CL_MAX_LINE_COLOUR_RATIO );
}

/**
 * True when a small region has the shape (and colour) of a defect.
 * At half maximum a cosmic ray or hot pixel is a point or a thin line (area <=
 * width x length); a firefly dot that is larger than a point is round. In
 * colour images the colour decides between a defect and an in-focus firefly
 * point or a firefly in flight (a short dash): see clIsDefectColour. A small
 * round blob (a bright hit over two or three photosites, demosaiced) is a
 * defect only in a colour no firefly has (clIsUnlikeFirefly), unless it is saturated (clipping turns
 * any bright light white), but only when `judgeRound` (neighbouring frames are
 * there to keep stars and lamps, which are white and round too).
 */
function clHasDefectShape( plane, w, h, x, y, queue, r, background, o, ring, scratch, judgeRound )
{
   const half = background + 0.5 * ( r.peak - background );
   const shape = clHalfMaxShape( plane, w, queue, r.area, half );
   const isRound = shape.count > CL_MAX_HALF_WIDTH[ o.radius ] * shape.length;
   const hasColour = o.channels && o.channels.length > 1;
   if ( isRound && ( !judgeRound || !hasColour || shape.count > CL_MAX_ROUND_DEFECT_AREA[ o.radius ] || clIsClipped( o.channels, w, queue, r.area ) ) )
      return false;
   if ( !hasColour )
      return true;
   const excess = clColourExcess( o.channels, w, h, x, y, o.radius, ring, scratch );
   return isRound ? clIsUnlikeFirefly( excess ) : clIsDefectColour( excess, shape.count <= CL_MAX_POINT_AREA[ o.radius ] );
}

/**
 * True for a colour no firefly has: blue the strongest channel, or red clearly
 * stronger than green (a yellow firefly in a white-balanced image has green at
 * least 55% of red). Fireflies are yellow-green: green is the strongest
 * channel in raw sensor colours, and green or red in balanced ones.
 */
function clIsUnlikeFirefly( excess )
{
   if ( excess.length < 3 )
      return false;
   const [ red, green, blue ] = excess;
   return ( blue > red && blue > green ) || ( red > green && green < CL_MAX_POINT_COLOUR_RATIO * red );
}

/** True when a channel has two or more pixels of the region at its maximum value there (a flat, clipped top). */
function clIsClipped( channels, w, queue, area )
{
   return channels.some( ch =>
   {
      let top = -Infinity, count = 0;
      for ( let k = 0; k < area; ++k )
      {
         const v = ch[ queue[ k ] ];
         if ( v > top ) { top = v; count = 1; }
         else if ( v === top ) ++count;
      }
      return count >= 2;
   } );
}

/**
 * True when a region larger than the maximum area (up to CL_TRACK_AREA_FACTOR
 * times) is a cosmic-ray track: a thin line at half maximum whose colour,
 * summed over the whole line, is white or one colour. A track crosses
 * photosites of every colour, so it is white overall, or changes colour along
 * its length; a short firefly trail is yellow-green all along.
 */
function clIsDefectTrack( plane, w, h, x, y, queue, r, background, o, ring, scratch )
{
   const shape = clHalfMaxShape( plane, w, queue, r.area, background + 0.5 * ( r.peak - background ) );
   if ( shape.count > CL_MAX_HALF_WIDTH[ o.radius ] * shape.length )
      return false;
   const excess = o.channels.map( ch =>
   {
      const bg = clRingMedian( ch, w, h, x, y, ring, scratch );
      let sum = 0;
      for ( let k = 0; k < r.area; ++k )
         sum += ch[ queue[ k ] ] - bg;
      return isFinite( sum ) ? Math.max( 0, sum ) : 0;
   } );
   return clIsDefectColour( excess, false );
}

/**
 * Finds cosmic-ray-like defects (sharp, small, isolated in time) in a detection plane.
 * @param {Float32Array} plane      detection plane of the frame
 * @param {object} o                { radius, noise (clNoiseMap), kSigma, sharpness, maxArea, drift, channels }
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
   const queue = new Int32Array( CL_TRACK_AREA_FACTOR * o.maxArea + 1 );
   const stats = { defects: 0, keptLarge: 0, keptSoft: 0, keptNeighbour: 0 };
   // round blobs and tracks are judged by their colour only when the neighbouring frames can keep
   // white stars and lamps; the hot pixel search (no neighbours) looks for single photosites only
   const byColour = neighbours.length > 0 && o.channels && o.channels.length > 1;
   // tile of every column, so that the inner loop does not divide
   const columnTile = Int32Array.from( { length: w }, ( _, x ) => Math.min( o.noise.cols - 1, Math.floor( x / o.noise.tile ) ) );
   for ( let y = 0; y < h; ++y )
   {
      const rowTile = Math.min( o.noise.rows - 1, Math.floor( y / o.noise.tile ) ) * o.noise.cols;
      for ( let x = 0; x < w; ++x )
      {
         const i = y * w + x;
         if ( state[ i ] !== CL_STATE_FREE || ( ignore !== null && ignore[ i ] !== 0 ) )
            continue;
         const sigma = o.noise.sigma[ rowTile + columnTile[ x ] ], thr = o.kSigma * sigma;
         // the local maximum test first: it stops at the first brighter neighbour, usually after one or two reads
         if ( !clIsLocalMax( plane, w, h, x, y ) || !clIsPeak( plane, w, h, x, y, inner, innerLinear, o.radius + 1, plane[ i ] - thr ) )
            continue;
         const v = plane[ i ];
         const ringLevel = clRingMedian( plane, w, h, x, y, inner, scratch );
         const background = clRingMedian( plane, w, h, x, y, outer, scratch );
         // on a bright surface (a large out-of-focus firefly) shot noise is far above the noise of the tile
         if ( !( v - background > CL_MIN_CONTRAST * ( background - clLevelAt( o.noise, x, y ) ) ) )
            continue;
         // sharp: the inner ring carries less than 1/sharpness of the peak above the background
         if ( !( ( ringLevel - background ) * o.sharpness < v - background ) )
         {
            ++stats.keptSoft;
            continue;
         }
         const low = Math.max( CL_LOW_SIGMAS * sigma, CL_GROW_FRACTION * ( v - background ) );
         let r = clGrowRegion( plane, w, h, i, background, low, o.maxArea, state, queue );
         let isTrack = false;
         if ( r.overflow && !r.touchesKept && byColour )
         {
            for ( let k = 0; k < r.area; ++k )
               state[ queue[ k ] ] = CL_STATE_FREE;
            r = clGrowRegion( plane, w, h, i, background, low, CL_TRACK_AREA_FACTOR * o.maxArea, state, queue );
            isTrack = !r.overflow;
         }
         let mark = CL_STATE_DEFECT;
         if ( r.overflow || ( isTrack && !clIsDefectTrack( plane, w, h, x, y, queue, r, background, o, outer, scratch ) ) )
         {
            mark = CL_STATE_KEPT;
            ++stats.keptLarge;
         }
         else if ( !isTrack && !clHasDefectShape( plane, w, h, x, y, queue, r, background, o, outer, scratch, byColour ) )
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

/**
 * Repairs the pixels of a frame set in `mask` (and not in `hot`, which may be
 * null) from that frame itself, the median of its unmasked pixels on the
 * nearest ring around them, and adds them to the maximum. Skipping them only
 * would leave a hole where the defect sits on light that is in this frame
 * only (a cosmic ray on a firefly).
 */
function clRepairInto( stack, planes, mask, hot )
{
   const w = stack.width, h = stack.height;
   const scratch = new Float64Array( 8 * CL_FILL_MAX_DISTANCE );
   for ( let i = 0; i < mask.length; ++i )
   {
      if ( !mask[ i ] || ( hot !== null && hot[ i ] ) )
         continue;
      const x = i % w, y = ( i - x ) / w;
      planes.forEach( ( src, c ) =>
      {
         const value = clRingMedianOutside( src, mask, w, h, x, y, scratch );
         if ( value > stack.planes[ c ][ i ] )
            stack.planes[ c ][ i ] = value;
      } );
   }
}

/** Median of the unmasked pixels on the nearest ring (from distance 1) that has at least 8 of them; -Infinity when none. */
function clRingMedianOutside( plane, mask, w, h, x, y, scratch )
{
   for ( let d = 1; d <= CL_FILL_MAX_DISTANCE; ++d )
   {
      let n = 0;
      for ( const [ dx, dy ] of clRingOffsets( d ) )
      {
         const qx = x + dx, qy = y + dy;
         if ( qx >= 0 && qy >= 0 && qx < w && qy < h && !mask[ qy * w + qx ] )
            scratch[ n++ ] = plane[ qy * w + qx ];
      }
      if ( n >= CL_REPAIR_SAMPLES )
         return scratch.subarray( 0, n ).sort()[ n >> 1 ];
   }
   return -Infinity;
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

if ( typeof module !== "undefined" && module.exports )
   module.exports = {
      CL_DEFECT_SIZES, CL_DEFAULT_MAX_AREA, CL_MAX_HALF_WIDTH, CL_DEFAULTS, CL_FILL_MAX_DISTANCE,
      clRadiusForSize, clMaxArea, clNoiseLag, clRingOffsets, clRingMedian, clQuantile, clMedian, clNoiseMap, clNoiseMapOf, clTailFactor, clNoiseAt, clMaskGrowth, clLevelAt, clDetectionPlane, clWindowMax, clIsPeak, clIsLocalMax,
      clGrowRegion, clHalfMaxShape, clColourExcess, clIsDefectColour, clHasDefectShape, clIsUnlikeFirefly, clIsClipped, clIsDefectTrack, clFindDefects, clDilate, clUnion, clHotMask, clCountRegions, clSampleIndices, clCreateStack, clAccumulate,
      clFillValue, clFinishStack, clRepairInto
   };
