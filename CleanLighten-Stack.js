// ----------------------------------------------------------------------------
// CleanLighten-Stack.js - the lighten composite itself (pure numeric code,
// shared by the script and the node tests).
//
// Rejected pixels of a frame do not take part in the maximum; they are
// repaired from the same frame instead, and pixels rejected in every frame
// (hot pixels) are filled from the composite around them.
//
// Optionally the second-brightest value of every pixel is kept too: a
// composite without the maximum, to paint over a light point that should not
// be there (with layers in an image editor).
// ----------------------------------------------------------------------------

const CL_FILL_MAX_DISTANCE = 16;
const CL_REPAIR_SAMPLES = 8;            // a repaired pixel is the median of at least 8 unmasked pixels
const CL_MAX_COUNT = 65535;

/** Offsets [dx, dy] of the square ring at Chebyshev distance d. */
function clStackRing( d )
{
   const out = [];
   for ( let dy = -d; dy <= d; ++dy )
      for ( let dx = -d; dx <= d; ++dx )
         if ( Math.max( Math.abs( dx ), Math.abs( dy ) ) === d )
            out.push( [ dx, dy ] );
   return out;
}

/** An empty maximum accumulator; with `keepSecond` it also keeps the second-brightest value. */
function clCreateStack( w, h, channels, keepSecond )
{
   const empty = () => Array.from( { length: channels }, () => new Float32Array( w * h ).fill( -Infinity ) );
   return { width: w, height: h, frames: 0, planes: empty(), second: keepSecond ? empty() : null, counts: new Uint16Array( w * h ) };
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
      if ( stack.second === null )
      {
         for ( let i = 0; i < n; ++i )
            if ( ( exclude === null || exclude[ i ] === 0 ) && src[ i ] > out[ i ] )
               out[ i ] = src[ i ];
         return;
      }
      const second = stack.second[ c ];
      for ( let i = 0; i < n; ++i )
         if ( exclude === null || exclude[ i ] === 0 )
            clPushValue( out, second, i, src[ i ] );
   } );
   for ( let i = 0; i < n; ++i )
      if ( ( exclude === null || exclude[ i ] === 0 ) && stack.counts[ i ] < CL_MAX_COUNT )
         ++stack.counts[ i ];
   ++stack.frames;
}

/** Adds one value to the maximum and (when kept) the second-brightest value of pixel i. */
function clPushValue( max, second, i, v )
{
   if ( v > max[ i ] )
   {
      if ( second !== null )
         second[ i ] = max[ i ];
      max[ i ] = v;
   }
   else if ( second !== null && v > second[ i ] )
      second[ i ] = v;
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
         clPushValue( stack.planes[ c ], stack.second === null ? null : stack.second[ c ], i,
                      clRingMedianOutside( src, mask, w, h, x, y, scratch ) ) );
   }
}

/** Median of the unmasked pixels on the nearest ring (from distance 1) that has at least 8 of them; -Infinity when none. */
function clRingMedianOutside( plane, mask, w, h, x, y, scratch )
{
   for ( let d = 1; d <= CL_FILL_MAX_DISTANCE; ++d )
   {
      let n = 0;
      for ( const [ dx, dy ] of clStackRing( d ) )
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
      for ( const [ dx, dy ] of clStackRing( d ) )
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

/** A copy of an accumulated plane where every pixel that never received data is filled from the ring around it. */
function clFilledPlane( src, counts, w, h, radius )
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
}

/**
 * Final composite: copies of the maximum planes where every pixel that never
 * received data (rejected in all frames) is filled from the ring around it.
 * @returns {{planes: Float32Array[], second: Float32Array[]|null, filled: number, rejected: Float32Array}}
 *          second: the second-brightest composite (the maximum where a pixel had a single value);
 *          rejected: fraction of the frames in which each pixel was rejected
 */
function clFinishStack( stack, radius )
{
   const w = stack.width, h = stack.height, counts = stack.counts;
   const planes = stack.planes.map( src => clFilledPlane( src, counts, w, h, radius ) );
   const second = stack.second === null ? null : stack.second.map( ( src, c ) =>
   {
      // a single value: nothing below the maximum, so the maximum; then the same filling
      const max = stack.planes[ c ];
      const complete = Float32Array.from( src, ( v, i ) => ( !isFinite( v ) && counts[ i ] > 0 ) ? max[ i ] : v );
      return clFilledPlane( complete, counts, w, h, radius );
   } );
   const rejected = new Float32Array( w * h );
   const frames = Math.max( 1, stack.frames );
   let filled = 0;
   for ( let i = 0; i < counts.length; ++i )
   {
      if ( counts[ i ] === 0 )
         ++filled;
      rejected[ i ] = ( frames - Math.min( counts[ i ], frames ) ) / frames;
   }
   return { planes: planes, second: second, filled: filled, rejected: rejected };
}

if ( typeof module !== "undefined" && module.exports )
   module.exports = { CL_FILL_MAX_DISTANCE, clCreateStack, clAccumulate, clPushValue, clRepairInto, clFillValue, clFinishStack };
