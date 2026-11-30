"use strict";

const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const core = require( "../CleanLighten-Core.js" );
const stackLib = require( "../CleanLighten-Stack.js" );

function rng( seed )
{
   let s = seed >>> 0;
   const uniform = () =>
   {
      s = ( s + 0x6D2B79F5 ) >>> 0;
      let t = s;
      t = Math.imul( t ^ ( t >>> 15 ), t | 1 );
      t ^= t + Math.imul( t ^ ( t >>> 7 ), t | 61 );
      return ( ( t ^ ( t >>> 14 ) ) >>> 0 ) / 4294967296;
   };
   return { uniform, gauss: () => Math.sqrt( -2 * Math.log( Math.max( uniform(), 1e-12 ) ) ) * Math.cos( 2 * Math.PI * uniform() ) };
}

const W = 160, H = 120, BG = 0.05, NOISE = 0.004, FRAMES = 8;
const STARS = [ [ 30, 15 ], [ 70, 100 ], [ 120, 60 ], [ 15, 70 ] ];
const COSMICS = [ { frame: 2, px: [ [ 100, 30 ] ] }, { frame: 4, px: [ [ 40, 95 ], [ 41, 95 ] ] },
                  { frame: 6, px: [ [ 140, 20 ], [ 141, 21 ], [ 142, 22 ] ] } ];
const HOTS = [ [ 130, 100 ], [ 10, 110 ], [ 90, 45 ] ];
const TRAIL = { frame: 3, from: [ 20, 30 ], to: [ 85, 70 ], amp: 0.4, sigma: 0.9 };
const DOT = { frame: 5, at: [ 110, 85 ], amp: 0.3, sigma: 1.6 };   // soft firefly blink

function addGauss( img, cx, cy, amp, sigma )
{
   const r = Math.ceil( 4 * sigma );
   for ( let y = Math.max( 0, Math.floor( cy ) - r ); y <= Math.min( H - 1, Math.ceil( cy ) + r ); ++y )
      for ( let x = Math.max( 0, Math.floor( cx ) - r ); x <= Math.min( W - 1, Math.ceil( cx ) + r ); ++x )
         img[ y * W + x ] += amp * Math.exp( -( ( x - cx ) ** 2 + ( y - cy ) ** 2 ) / ( 2 * sigma * sigma ) );
}

function lineDistance( x, y, a, b )
{
   const dx = b[ 0 ] - a[ 0 ], dy = b[ 1 ] - a[ 1 ];
   const t = Math.max( 0, Math.min( 1, ( ( x - a[ 0 ] ) * dx + ( y - a[ 1 ] ) * dy ) / ( dx * dx + dy * dy ) ) );
   return Math.hypot( x - a[ 0 ] - t * dx, y - a[ 1 ] - t * dy );
}

/** Mono frames of a fixed-tripod night scene: drifting stars, one firefly trail, cosmic rays, hot pixels. */
function scene( seed )
{
   const r = rng( seed );
   const frames = [];
   for ( let f = 0; f < FRAMES; ++f )
   {
      const img = new Float32Array( W * H );
      for ( let i = 0; i < img.length; ++i )
         img[ i ] = BG + NOISE * r.gauss();
      STARS.forEach( ( [ x, y ] ) => addGauss( img, x + f, y, 0.3, 0.75 ) );   // undersampled, 1 px per frame
      if ( f === TRAIL.frame )
         for ( let y = 0; y < H; ++y )
            for ( let x = 0; x < W; ++x )
            {
               const d = lineDistance( x, y, TRAIL.from, TRAIL.to );
               if ( d < 4 )
                  img[ y * W + x ] += TRAIL.amp * Math.exp( -d * d / ( 2 * TRAIL.sigma ** 2 ) );
            }
      if ( f === DOT.frame )
         addGauss( img, DOT.at[ 0 ], DOT.at[ 1 ], DOT.amp, DOT.sigma );
      COSMICS.filter( c => c.frame === f ).forEach( c => c.px.forEach( ( [ x, y ] ) => { img[ y * W + x ] += 0.8; } ) );
      HOTS.forEach( ( [ x, y ] ) => { img[ y * W + x ] += 0.5; } );
      frames.push( img );
   }
   return frames;
}

function options( frame, radius )
{
   return { radius: radius, noise: core.clNoiseMap( frame, W, H, core.clNoiseLag( radius ) ), kSigma: 5, sharpness: 3,
            maxArea: core.clMaxArea( radius, 0 ), drift: 3 };
}

/** Options for a colour frame: noise measured on its channels, as the engine does. */
function colourOptions( channels, radius )
{
   return Object.assign( options( core.clDetectionPlane( channels ), radius ), { noise: core.clNoiseMapOf( channels, W, H, core.clNoiseLag( radius ) ), channels: channels } );
}

/** The whole pipeline of the engine on in-memory mono frames. */
function cleanLighten( frames, radius, hot )
{
   let hotMask = null;
   if ( hot )
   {
      const counts = new Uint16Array( W * H );
      frames.forEach( f => core.clFindDefects( f, W, H, options( f, radius ), [], null ).mask.forEach( ( m, i ) => { counts[ i ] += m; } ) );
      hotMask = core.clDilate( core.clHotMask( counts, frames.length, 0.5 ), W, H, radius > 0 ? 1 : 0 );
   }
   const stack = stackLib.clCreateStack( W, H, 1 );
   const stats = [];
   frames.forEach( ( f, k ) =>
   {
      const neighbours = [ frames[ k - 1 ], frames[ k + 1 ] ].filter( n => n );
      const d = core.clFindDefects( f, W, H, options( f, radius ), neighbours, hotMask );
      stats.push( d );
      stackLib.clAccumulate( stack, [ f ], core.clUnion( core.clDilate( d.mask, W, H, core.clMaskGrowth( radius ) ), hotMask ) );
   } );
   return { result: stackLib.clFinishStack( stack, radius ), stats: stats };
}

function plainMax( frames )
{
   const out = new Float32Array( W * H ).fill( -Infinity );
   frames.forEach( f => f.forEach( ( v, i ) => { if ( v > out[ i ] ) out[ i ] = v; } ) );
   return out;
}

const at = ( img, x, y ) => img[ y * W + x ];
const CLEAN_LIMIT = BG + 6 * NOISE;

test( "clRingOffsets gives 8, 16 and 24 pixels at distances 1, 2 and 3", () =>
{
   assert.deepEqual( [ 1, 2, 3 ].map( d => core.clRingOffsets( d ).length ), [ 8, 16, 24 ] );
   assert.ok( core.clRingOffsets( 2 ).every( ( [ dx, dy ] ) => Math.max( Math.abs( dx ), Math.abs( dy ) ) === 2 ) );
} );

test( "clRadiusForSize and clMaxArea map sizes and defaults; bad sizes throw", () =>
{
   assert.deepEqual( [ 1, 3, 5 ].map( core.clRadiusForSize ), [ 0, 1, 2 ] );
   assert.throws( () => core.clRadiusForSize( 2 ), /defect size/ );
   assert.equal( core.clMaxArea( 1, 0 ), core.CL_DEFAULT_MAX_AREA[ 1 ] );
   assert.equal( core.clMaxArea( 1, 12 ), 12 );
} );

test( "clNoiseMap measures white noise and ignores a smooth gradient", () =>
{
   const r = rng( 3 ), img = new Float32Array( 400 * 300 );
   for ( let y = 0; y < 300; ++y )
      for ( let x = 0; x < 400; ++x )
         img[ y * 400 + x ] = 0.1 + 0.3 * x / 400 + 0.01 * r.gauss();
   [ 1, 2 ].forEach( lag =>
   {
      const map = core.clNoiseMap( img, 400, 300, lag );
      [ [ 10, 10 ], [ 390, 290 ], [ 200, 150 ] ].forEach( ( [ x, y ] ) =>
         assert.ok( Math.abs( core.clNoiseAt( map, x, y ) - 0.01 ) < 0.0012, "lag " + lag + " at " + x + "," + y + ": " + core.clNoiseAt( map, x, y ) ) );
   } );
} );

test( "clNoiseMap: sharp bright edges in one part of the frame do not raise the noise elsewhere", () =>
{
   // twilight frame: bright sky between dark tree trunks on the left, plain dark forest on the right
   const w = 1024, h = 512, r = rng( 11 ), img = new Float32Array( w * h );
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
         img[ y * w + x ] = 0.002 + ( ( x < 300 && ( x >> 3 ) % 2 === 0 ) ? 0.6 : 0 ) + 0.0006 * r.gauss();
   const map = core.clNoiseAt( core.clNoiseMap( img, w, h, 3 ), 900, 300 );
   assert.ok( Math.abs( map - 0.0006 ) < 0.0002, "noise in the plain part: " + map );
} );

test( "clNoiseMap never goes below half the 8-bit quantization step", () =>
{
   const img = new Float32Array( 200 * 100 );   // black sky with a few 1-DN pixels
   for ( let i = 0; i < img.length; i += 37 )
      img[ i ] = 1 / 255;
   assert.ok( Math.abs( core.clNoiseAt( core.clNoiseMap( img, 200, 100, 1 ), 50, 50 ) - 0.5 / 255 ) < 1e-9 );
   assert.ok( core.clNoiseAt( core.clNoiseMap( new Float32Array( 100 ), 10, 10, 1 ), 5, 5 ) > 0 );
} );

test( "clDetectionPlane is the plane itself for mono and the channel maximum for RGB", () =>
{
   const a = Float32Array.from( [ 1, 5, 2 ] ), b = Float32Array.from( [ 3, 1, 2 ] ), c = Float32Array.from( [ 0, 0, 9 ] );
   assert.equal( core.clDetectionPlane( [ a ] ), a );
   assert.deepEqual( Array.from( core.clDetectionPlane( [ a, b, c ] ) ), [ 3, 5, 9 ] );
} );

test( "clDilate grows a mask by r pixels without changing the input", () =>
{
   const m = new Uint8Array( 25 );
   m[ 12 ] = 1;
   const d = core.clDilate( m, 5, 5, 1 );
   assert.equal( d.reduce( ( s, v ) => s + v, 0 ), 9 );
   assert.equal( m.reduce( ( s, v ) => s + v, 0 ), 1 );
   assert.notEqual( core.clDilate( m, 5, 5, 0 ), m );
} );

test( "clHotMask needs the fraction of samples and at least 2", () =>
{
   const counts = Uint16Array.from( [ 0, 1, 2, 3, 4 ] );
   assert.deepEqual( Array.from( core.clHotMask( counts, 6, 0.5 ) ), [ 0, 0, 0, 1, 1 ] );
   assert.deepEqual( Array.from( core.clHotMask( counts, 1, 0.5 ) ), [ 0, 0, 1, 1, 1 ] );
} );

test( "clCountRegions counts 8-connected regions", () =>
{
   const m = Uint8Array.from( [ 1, 0, 0, 1,
                                0, 1, 0, 1,
                                0, 0, 0, 0 ] );
   assert.equal( core.clCountRegions( m, 4, 3 ), 2 );
   assert.equal( core.clCountRegions( new Uint8Array( 12 ), 4, 3 ), 0 );
} );

test( "clHalfMaxShape measures area and length at half maximum", () =>
{
   const w = 9, plane = new Float32Array( 81 );
   const pts = [ [ 2, 2 ], [ 3, 3 ], [ 4, 4 ], [ 5, 5 ] ];
   pts.forEach( ( [ x, y ] ) => { plane[ y * w + x ] = 1; } );
   const queue = Int32Array.from( pts.map( ( [ x, y ] ) => y * w + x ) );
   assert.deepEqual( core.clHalfMaxShape( plane, w, queue, 4, 0.5 ), { count: 4, length: 4 } );
} );

/** RGB frames: noise, plus one dash drawn with the given colour in the middle frame. */
function colourDash( colour, seed )
{
   const r = rng( seed );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) ) );
   for ( let k = 0; k < 6; ++k )
      [ 0, 1, 2 ].forEach( c => { frames[ 1 ][ c ][ ( 50 + k ) * W + 50 + k ] += colour[ c ]; } );
   return frames;
}

test( "a thin single-colour streak is removed, a thin yellow dash (firefly in flight) is kept", () =>
{
   [ [ [ 0.0, 0.4, 0.02 ], 1 ], [ [ 0.4, 0.3, 0.1 ], 0 ] ].forEach( ( [ colour, expected ] ) =>
   {
      const frames = colourDash( colour, 11 );
      const planes = frames.map( core.clDetectionPlane );
      const o = colourOptions( frames[ 1 ], 0 );
      const d = core.clFindDefects( planes[ 1 ], W, H, o, [ planes[ 0 ], planes[ 2 ] ], null );
      assert.equal( at( d.mask, 52, 52 ), expected, "colour " + colour );
   } );
} );

test( "a single hot photosite is removed whatever its colour after demosaicing", () =>
{
   const frames = colourDash( [ 0, 0, 0 ], 12 );
   [ 0, 1, 2 ].forEach( c => { frames[ 1 ][ c ][ 70 * W + 70 ] += 0.5; } );   // white point
   const planes = frames.map( core.clDetectionPlane );
   const o = colourOptions( frames[ 1 ], 0 );
   assert.equal( at( core.clFindDefects( planes[ 1 ], W, H, o, [ planes[ 0 ], planes[ 2 ] ], null ).mask, 70, 70 ), 1 );
} );

/**
 * Three RGB frames with one object in the middle frame at (80, 60): each channel gets
 * `centre[c]` at the centre pixel and `ring[c]` x DEMOSAIC_KERNEL around it (so 1 px at
 * half maximum, like an in-focus dot or a photosite hit after demosaicing).
 */
function colourPoint( centre, ring, seed )
{
   const r = rng( seed );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) ) );
   for ( let c = 0; c < 3; ++c )
      for ( let dy = -1; dy <= 1; ++dy )
         for ( let dx = -1; dx <= 1; ++dx )
            frames[ 1 ][ c ][ ( 60 + dy ) * W + 80 + dx ] += ( dx === 0 && dy === 0 ) ? centre[ c ] : ring[ c ] * DEMOSAIC_KERNEL[ dy + 1 ][ dx + 1 ] / 0.4;
   return frames;
}

function pointRemoved( centre, ring, seed )
{
   const frames = colourPoint( centre, ring, seed );
   const planes = frames.map( core.clDetectionPlane );
   const o = colourOptions( frames[ 1 ], 1 );
   return at( core.clFindDefects( planes[ 1 ], W, H, o, [ planes[ 0 ], planes[ 2 ] ], null ).mask, 80, 60 );
}

test( "a sharp yellow-green firefly point (1 px at half maximum) is kept", () =>
{
   assert.equal( pointRemoved( [ 0.42, 0.6, 0.27 ], [ 0.42, 0.6, 0.27 ], 21 ), 0 );
} );

test( "a single red or blue photosite after demosaicing (white-ish centre, one-colour ring) is removed", () =>
{
   assert.equal( pointRemoved( [ 0.6, 0.35, 0.3 ], [ 0.6, 0.02, 0.01 ], 22 ), 1 );
   assert.equal( pointRemoved( [ 0.3, 0.35, 0.6 ], [ 0.01, 0.02, 0.6 ], 23 ), 1 );
} );

test( "a green photosite (red and blue leak equally), a white and a blue-white point are removed", () =>
{
   assert.equal( pointRemoved( [ 0.4, 0.6, 0.4 ], [ 0.25, 0.6, 0.25 ], 24 ), 1 );
   assert.equal( pointRemoved( [ 0.6, 0.6, 0.6 ], [ 0.6, 0.6, 0.6 ], 25 ), 1 );
   assert.equal( pointRemoved( [ 0.4, 0.56, 0.6 ], [ 0.4, 0.56, 0.6 ], 26 ), 1 );
} );

test( "a thin greenish-yellow dash (firefly in flight, weak red) is kept", () =>
{
   [ 13, 14 ].forEach( seed =>
   {
      const frames = colourDash( [ 0.2, 0.4, 0.08 ], seed );
      const planes = frames.map( core.clDetectionPlane );
      const o = colourOptions( frames[ 1 ], 0 );
      assert.equal( at( core.clFindDefects( planes[ 1 ], W, H, o, [ planes[ 0 ], planes[ 2 ] ], null ).mask, 52, 52 ), 0 );
   } );
} );

test( "clColourExcess sums each channel over the box around the peak, in channel order", () =>
{
   const w = 9, h = 9, ch = [ 0.1, 0.2, 0.3 ].map( v => new Float32Array( w * h ).fill( v ) );
   ch[ 1 ][ 4 * w + 4 ] += 1; ch[ 0 ][ 4 * w + 3 ] += 0.5; ch[ 2 ][ 0 ] += 9;   // the corner is outside the box
   const ring = core.clRingOffsets( 3 );
   const e = core.clColourExcess( ch, w, h, 4, 4, 1, ring, new Float64Array( ring.length ) );
   assert.deepEqual( Array.from( e, v => Math.round( v * 1000 ) / 1000 ), [ 0.5, 1, 0 ] );
} );

test( "clIsDefectColour: even leak, one colour or a cool point is a defect; warm light is not", () =>
{
   assert.equal( core.clIsDefectColour( [ 0.6, 1, 0.38 ], true ), false );   // yellow-green firefly point
   assert.equal( core.clIsDefectColour( [ 1, 0.8, 0.45 ], true ), false );   // orange point
   assert.equal( core.clIsDefectColour( [ 0.52, 1, 0.5 ], true ), true );    // green photosite
   assert.equal( core.clIsDefectColour( [ 1, 0.3, 0.2 ], true ), true );     // red photosite
   assert.equal( core.clIsDefectColour( [ 0.68, 0.94, 1 ], true ), true );   // blue-white point
   assert.equal( core.clIsDefectColour( [ 0.45, 1, 0.2 ], false ), false );  // greenish dash
   assert.equal( core.clIsDefectColour( [ 0.1, 1, 0.02 ], false ), true );   // one-colour streak
   assert.equal( core.clIsDefectColour( [ 0.45, 1, 0.74 ], false ), true );  // cyan dash (green and blue): no firefly
   assert.equal( core.clIsDefectColour( [ 0.47, 0.6, 1 ], false ), true );   // bluish dash
   assert.equal( core.clIsDefectColour( [ 0, 0, 0 ], true ), true );
} );

test( "a small round firefly dot is kept although it is sharp and small", () =>
{
   const r = rng( 9 ), frames = [];
   for ( let f = 0; f < 3; ++f )
   {
      const img = new Float32Array( W * H );
      for ( let i = 0; i < img.length; ++i )
         img[ i ] = BG + NOISE * r.gauss();
      frames.push( img );
   }
   addGauss( frames[ 1 ], 60.5, 60.5, 0.4, 0.8 );   // about 2 x 2 pixels at half maximum
   const o = options( frames[ 1 ], 0 );
   const d = core.clFindDefects( frames[ 1 ], W, H, o, [ frames[ 0 ], frames[ 2 ] ], null );
   assert.equal( at( d.mask, 60, 60 ) + at( d.mask, 61, 61 ), 0 );
} );

test( "clSampleIndices spreads the samples over the sequence", () =>
{
   assert.deepEqual( core.clSampleIndices( 3, 5 ), [ 0, 1, 2 ] );
   assert.deepEqual( core.clSampleIndices( 9, 3 ), [ 0, 4, 8 ] );
} );

test( "clAccumulate skips excluded pixels and clFinishStack fills never-used pixels", () =>
{
   const w = 5, h = 5, stack = stackLib.clCreateStack( w, h, 1 );
   const a = new Float32Array( 25 ).fill( 0.2 ), b = new Float32Array( 25 ).fill( 0.3 );
   a[ 12 ] = 1; b[ 12 ] = 1;
   const exclude = new Uint8Array( 25 );
   exclude[ 12 ] = 1;
   stackLib.clAccumulate( stack, [ a ], exclude );
   stackLib.clAccumulate( stack, [ b ], exclude );
   assert.throws( () => stackLib.clAccumulate( stack, [ a, b ], null ), /Channel count/ );
   const done = stackLib.clFinishStack( stack, 0 );
   assert.equal( done.filled, 1 );
   assert.ok( Math.abs( done.planes[ 0 ][ 12 ] - 0.3 ) < 1e-6 );
   assert.ok( Math.abs( done.planes[ 0 ][ 0 ] - 0.3 ) < 1e-6 );
   assert.equal( done.rejected[ 12 ], 1 );
   assert.equal( done.rejected[ 0 ], 0 );
   assert.equal( stack.planes[ 0 ][ 12 ], -Infinity );   // the accumulator itself is not changed
} );

test( "a plain maximum keeps the cosmic rays and hot pixels (the problem)", () =>
{
   const max = plainMax( scene( 1 ) );
   COSMICS.forEach( c => c.px.forEach( ( [ x, y ] ) => assert.ok( at( max, x, y ) > 0.5 ) ) );
   HOTS.forEach( ( [ x, y ] ) => assert.ok( at( max, x, y ) > 0.5 ) );
} );

test( "cosmic rays and hot pixels are removed, the firefly trail, the soft blink and the stars are kept", () =>
{
   const frames = scene( 1 );
   const { result } = cleanLighten( frames, 0, true );
   const img = result.planes[ 0 ];
   COSMICS.forEach( c => c.px.forEach( ( [ x, y ] ) => assert.ok( at( img, x, y ) < CLEAN_LIMIT, "cosmic at " + x + "," + y + ": " + at( img, x, y ) ) ) );
   HOTS.forEach( ( [ x, y ] ) => assert.ok( at( img, x, y ) < CLEAN_LIMIT, "hot at " + x + "," + y + ": " + at( img, x, y ) ) );
   // the whole firefly trail is kept at full brightness
   for ( let t = 0; t <= 1; t += 0.05 )
   {
      const x = Math.round( TRAIL.from[ 0 ] + t * ( TRAIL.to[ 0 ] - TRAIL.from[ 0 ] ) );
      const y = Math.round( TRAIL.from[ 1 ] + t * ( TRAIL.to[ 1 ] - TRAIL.from[ 1 ] ) );
      const expected = at( frames[ TRAIL.frame ], x, y );
      assert.ok( at( img, x, y ) >= expected - 1e-6, "trail at " + x + "," + y );
   }
   assert.ok( at( img, DOT.at[ 0 ], DOT.at[ 1 ] ) >= at( frames[ DOT.frame ], DOT.at[ 0 ], DOT.at[ 1 ] ) - 1e-6, "soft blink" );
   // every star position of every frame (the star trail) is kept
   STARS.forEach( ( [ x, y ] ) =>
   {
      for ( let f = 0; f < FRAMES; ++f )
         assert.ok( at( img, x + f, y ) >= at( frames[ f ], x + f, y ) - 1e-6, "star " + x + "," + y + " frame " + f );
   } );
} );

test( "the result is identical to the plain maximum away from the defects", () =>
{
   const frames = scene( 2 );
   const { result } = cleanLighten( frames, 0, true );
   const max = plainMax( frames );
   const defects = [ ...COSMICS.flatMap( c => c.px ), ...HOTS ];
   let changed = 0;
   for ( let y = 0; y < H; ++y )
      for ( let x = 0; x < W; ++x )
      {
         const near = defects.some( ( [ dx, dy ] ) => Math.abs( dx - x ) <= 2 && Math.abs( dy - y ) <= 2 );
         if ( !near && Math.abs( at( result.planes[ 0 ], x, y ) - at( max, x, y ) ) > 1e-6 )
            ++changed;
      }
   assert.ok( changed < 0.002 * W * H, "changed pixels away from defects: " + changed );
} );

test( "without the hot pixel search a hot pixel is kept (it is present in the neighbouring frames)", () =>
{
   const { result } = cleanLighten( scene( 1 ), 0, false );
   HOTS.forEach( ( [ x, y ] ) => assert.ok( at( result.planes[ 0 ], x, y ) > 0.5 ) );
   COSMICS.forEach( c => c.px.forEach( ( [ x, y ] ) => assert.ok( at( result.planes[ 0 ], x, y ) < CLEAN_LIMIT ) ) );
} );

/** 3x3 kernel (centre 0.4, sides 0.1, corners 0.05): a defect spread like by demosaicing (1 px at half maximum). */
const DEMOSAIC_KERNEL = [ [ 0.05, 0.1, 0.05 ], [ 0.1, 0.4, 0.1 ], [ 0.05, 0.1, 0.05 ] ];
function blur3( img )
{
   const out = new Float32Array( img.length );
   for ( let y = 0; y < H; ++y )
      for ( let x = 0; x < W; ++x )
      {
         let s = 0;
         for ( let dy = -1; dy <= 1; ++dy )
            for ( let dx = -1; dx <= 1; ++dx )
               s += DEMOSAIC_KERNEL[ dy + 1 ][ dx + 1 ] * img[ Math.min( H - 1, Math.max( 0, y + dy ) ) * W + Math.min( W - 1, Math.max( 0, x + dx ) ) ];
         out[ y * W + x ] = s;
      }
   return out;
}

test( "demosaiced (blurred) defects are removed with the 3-pixel defect size", () =>
{
   const frames = scene( 4 ).map( blur3 );
   const { result } = cleanLighten( frames, 1, true );
   const img = result.planes[ 0 ];
   const limit = BG + 6 * NOISE;
   COSMICS.forEach( c => c.px.forEach( ( [ x, y ] ) => assert.ok( at( img, x, y ) < limit, "cosmic at " + x + "," + y + ": " + at( img, x, y ) ) ) );
   HOTS.forEach( ( [ x, y ] ) => assert.ok( at( img, x, y ) < limit, "hot at " + x + "," + y + ": " + at( img, x, y ) ) );
   for ( let t = 0; t <= 1; t += 0.05 )
   {
      const x = Math.round( TRAIL.from[ 0 ] + t * ( TRAIL.to[ 0 ] - TRAIL.from[ 0 ] ) );
      const y = Math.round( TRAIL.from[ 1 ] + t * ( TRAIL.to[ 1 ] - TRAIL.from[ 1 ] ) );
      assert.ok( at( img, x, y ) >= at( frames[ TRAIL.frame ], x, y ) - 1e-6, "trail at " + x + "," + y );
   }
} );

test( "a single frame (no neighbours) still has its sharp defects removed", () =>
{
   const f = scene( 5 )[ TRAIL.frame ];
   const d = core.clFindDefects( f, W, H, options( f, 0 ), [], null );
   HOTS.forEach( ( [ x, y ] ) => assert.equal( at( d.mask, x, y ), 1 ) );
   for ( let t = 0; t <= 1; t += 0.1 )
   {
      const x = Math.round( TRAIL.from[ 0 ] + t * ( TRAIL.to[ 0 ] - TRAIL.from[ 0 ] ) );
      const y = Math.round( TRAIL.from[ 1 ] + t * ( TRAIL.to[ 1 ] - TRAIL.from[ 1 ] ) );
      assert.equal( at( d.mask, x, y ), 0, "trail at " + x + "," + y );
   }
} );

test( "a bright demosaiced cosmic ray with a wide faint halo is removed, not kept as a large object", () =>
{
   const r = rng( 21 ), frames = [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) );
   addGauss( frames[ 1 ], 80, 60, 0.8, 0.7 );     // the hit: a point at half maximum ...
   addGauss( frames[ 1 ], 80, 60, 0.03, 2.5 );    // ... with a halo above 2.5 sigma over more than 20 pixels
   const { result, stats } = cleanLighten( frames, 1, false );
   assert.equal( stats[ 1 ].defects, 1 );
   assert.equal( stats[ 1 ].keptLarge, 0 );
   for ( let dy = -3; dy <= 3; ++dy )
      for ( let dx = -3; dx <= 3; ++dx )
         assert.ok( at( result.planes[ 0 ], 80 + dx, 60 + dy ) < CLEAN_LIMIT, "halo at " + dx + "," + dy + ": " + at( result.planes[ 0 ], 80 + dx, 60 + dy ) );
} );

test( "clMaskGrowth reaches the demosaicing halo: 1 px for raw/mono, radius + 1 otherwise", () =>
{
   assert.deepEqual( [ 0, 1, 2 ].map( core.clMaskGrowth ), [ 1, 2, 3 ] );
} );

test( "a bright two-pixel hit with a fainter pixel beside it and a faint halo is removed", () =>
{
   const r = rng( 23 ), frames = [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) );
   frames[ 1 ][ 60 * W + 80 ] += 0.9;           // a short track over two pixels ...
   frames[ 1 ][ 61 * W + 80 ] += 0.9;
   frames[ 1 ][ 59 * W + 79 ] += 0.12;          // ... a fainter pixel above it, met first by the scan ...
   addGauss( frames[ 1 ], 80, 60, 0.03, 2.5 );  // ... and the faint demosaicing halo
   const { result, stats } = cleanLighten( frames, 1, false );
   assert.equal( stats[ 1 ].defects, 1 );
   assert.equal( stats[ 1 ].keptLarge, 0 );
   assert.ok( at( result.planes[ 0 ], 80, 60 ) < CLEAN_LIMIT && at( result.planes[ 0 ], 79, 59 ) < CLEAN_LIMIT );
} );

test( "clIsLocalMax: no 8-neighbour is brighter", () =>
{
   const img = Float32Array.from( [ 0, 0, 0, 0, 2, 1, 0, 1, 1 ] );
   assert.equal( core.clIsLocalMax( img, 3, 3, 1, 1 ), true );
   assert.equal( core.clIsLocalMax( img, 3, 3, 2, 1 ), false );
} );

/** Three RGB frames with a sharp round blob (about 2 x 2 px at half maximum) in the middle frame. */
function blobRemoved( colour, seed, clip, withoutNeighbours )
{
   const r = rng( seed );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) ) );
   frames[ 1 ].forEach( ( plane, c ) =>
   {
      addGauss( plane, 60.5, 60.5, colour[ c ], 0.8 );
      if ( clip )
         plane.forEach( ( v, i ) => { plane[ i ] = Math.min( v, clip ); } );
   } );
   const planes = frames.map( core.clDetectionPlane );
   const o = colourOptions( frames[ 1 ], 1 );
   const mask = core.clFindDefects( planes[ 1 ], W, H, o, withoutNeighbours ? [] : [ planes[ 0 ], planes[ 2 ] ], null ).mask;
   return at( mask, 60, 60 ) | at( mask, 61, 61 );
}

test( "a small round blob in a defect colour is removed (a hit over two photosites), a warm one is kept", () =>
{
   assert.equal( blobRemoved( [ 0.5, 0.5, 0.55 ], 31 ), 1, "white-blue" );
   assert.equal( blobRemoved( [ 0.6, 0.12, 0.07 ], 32 ), 1, "red" );
   assert.equal( blobRemoved( [ 0.3, 0.5, 0.15 ], 33 ), 0, "yellow-green firefly dot" );
} );

test( "a saturated round blob is kept whatever its colour (clipping makes any light white)", () =>
{
   assert.equal( blobRemoved( [ 0.9, 0.9, 0.9 ], 34, 0.4 ), 0 );
} );

/** Three RGB frames with a thin diagonal track of 15 px in the middle frame (segments of 5 px). */
function trackRemoved( segmentColours, seed )
{
   const r = rng( seed );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) ) );
   for ( let k = 0; k < 15; ++k )
   {
      const colour = segmentColours[ Math.floor( k / 5 ) % segmentColours.length ];
      [ 0, 1, 2 ].forEach( c => addGauss( frames[ 1 ][ c ], 60 + k * 0.4, 40 + k, colour[ c ], 0.6 ) );
   }
   const planes = frames.map( core.clDetectionPlane );
   const o = colourOptions( frames[ 1 ], 1 );
   const d = core.clFindDefects( planes[ 1 ], W, H, o, [ planes[ 0 ], planes[ 2 ] ], null );
   return d.mask.reduce( ( n, m ) => n + m, 0 ) > 0 ? 1 : 0;
}

test( "a cosmic-ray track longer than the maximum area is removed when the whole track is white or changes colour", () =>
{
   assert.equal( trackRemoved( [ [ 0.3, 0.05, 0.03 ], [ 0.05, 0.3, 0.05 ], [ 0.03, 0.05, 0.3 ] ], 41 ), 1, "red, green, blue segments" );
   assert.equal( trackRemoved( [ [ 0.25, 0.25, 0.26 ] ], 42 ), 1, "white" );
} );

test( "a short firefly trail (thin, yellow-green, longer than the maximum area) is kept", () =>
{
   assert.equal( trackRemoved( [ [ 0.15, 0.3, 0.06 ] ], 43 ), 0 );
} );

test( "the hot pixel search (no neighbouring frames) keeps white round blobs: stars and lamps are in every frame too", () =>
{
   assert.equal( blobRemoved( [ 0.5, 0.5, 0.55 ], 35, 0, true ), 0 );
} );

test( "a dim green round dot (a faint firefly) is kept: only blue or red round blobs are judged defects", () =>
{
   assert.equal( blobRemoved( [ 0.06, 0.3, 0.04 ], 36 ), 0, "dim green dot" );
   assert.equal( blobRemoved( [ 0.12, 0.3, 0.12 ], 37 ), 0, "green with an even leak" );
} );

/** A frame with a large, flat, bright out-of-focus firefly (shot noise) that is in this frame only. */
function bokehFrames( seed )
{
   const r = rng( seed );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: W * H }, () => BG + NOISE * r.gauss() ) ) );
   const level = [ 0.25, 0.3, 0.06 ];
   for ( let y = 30; y < 90; ++y )
      for ( let x = 40; x < 120; ++x )
         if ( ( ( x - 80 ) / 40 ) ** 2 + ( ( y - 60 ) / 30 ) ** 2 < 1 )
            [ 0, 1, 2 ].forEach( c => { frames[ 1 ][ c ][ y * W + x ] += level[ c ] + 4 * NOISE * r.gauss(); } );
   return frames;
}

test( "shot noise inside a bright one-frame blob is not taken for defects", () =>
{
   // a frame of many noise tiles with the blob in one of them, as in a real 24 MP frame
   const w = 768, h = 512, r = rng( 51 );
   const frames = [ 0, 1, 2 ].map( () => [ 0, 1, 2 ].map( () => Float32Array.from( { length: w * h }, () => BG + NOISE * r.gauss() ) ) );
   const level = [ 0.25, 0.3, 0.06 ];
   for ( let y = 100; y < 160; ++y )
      for ( let x = 340; x < 420; ++x )
         if ( ( ( x - 380 ) / 40 ) ** 2 + ( ( y - 130 ) / 30 ) ** 2 < 1 )
            [ 0, 1, 2 ].forEach( c => { frames[ 1 ][ c ][ y * w + x ] += level[ c ] + 4 * NOISE * r.gauss(); } );
   const planes = frames.map( core.clDetectionPlane );
   const o = { radius: 1, noise: core.clNoiseMapOf( frames[ 1 ], w, h, core.clNoiseLag( 1 ) ), kSigma: 5, sharpness: 3,
               maxArea: core.clMaxArea( 1, 0 ), drift: 3, channels: frames[ 1 ] };
   const d = core.clFindDefects( planes[ 1 ], w, h, o, [ planes[ 0 ], planes[ 2 ] ], null );
   assert.equal( d.defects, 0 );
} );

test( "a cosmic ray on a one-frame firefly is repaired from that frame, leaving no hole in the composite", () =>
{
   const frames = bokehFrames( 52 );
   [ 0, 1, 2 ].forEach( c => { frames[ 1 ][ c ][ 60 * W + 80 ] += 1.5; } );   // a white hit in the middle of the blob
   const stack = stackLib.clCreateStack( W, H, 3 );
   frames.forEach( ( f, k ) =>
   {
      const planes = frames.map( core.clDetectionPlane );
      const o = colourOptions( f, 1 );
      const neighbours = [ planes[ k - 1 ], planes[ k + 1 ] ].filter( p => p );
      const mask = core.clDilate( core.clFindDefects( planes[ k ], W, H, o, neighbours, null ).mask, W, H, core.clMaskGrowth( 1 ) );
      stackLib.clAccumulate( stack, f, mask );
      stackLib.clRepairInto( stack, f, mask, null );
   } );
   const out = stackLib.clFinishStack( stack, 1 ).planes;
   assert.ok( Math.abs( at( out[ 1 ], 80, 60 ) - ( BG + 0.3 ) ) < 0.05, "middle of the blob: " + at( out[ 1 ], 80, 60 ) );
} );
