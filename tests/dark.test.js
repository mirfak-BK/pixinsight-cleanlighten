"use strict";

const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const core = require( "../CleanLighten-Calibration.js" );

test( "clSubtractDark subtracts the dark, adds the pedestal, clips at 0 and leaves the inputs unchanged", () =>
{
   const light = Float32Array.from( [ 0.5, 0.1, 0.02, NaN ] );
   const dark = Float32Array.from( [ 0.1, 0.1, 0.05, 0.1 ] );
   const out = core.clSubtractDark( light, dark, 0.01 );
   assert.deepEqual( Array.from( out, v => Math.round( v * 1e6 ) / 1e6 ), [ 0.41, 0.01, 0, 0 ] );
   assert.equal( light[ 0 ], 0.5 );
   assert.equal( dark[ 0 ], Math.fround( 0.1 ) );
   assert.throws( () => core.clSubtractDark( light, new Float32Array( 3 ), 0 ), /size/ );
} );

test( "clAutoPedestal keeps all but a tiny fraction of the dark-subtracted pixels above 0", () =>
{
   const w = 400, h = 400, light = new Float32Array( w * h ), dark = new Float32Array( w * h );
   let s = 1;
   const gauss = () => { s = ( s * 16807 ) % 2147483647; const u = s / 2147483647; s = ( s * 16807 ) % 2147483647; const v = s / 2147483647;
                         return Math.sqrt( -2 * Math.log( Math.max( u, 1e-12 ) ) ) * Math.cos( 2 * Math.PI * v ); };
   for ( let i = 0; i < w * h; ++i ) { dark[ i ] = 0.03; light[ i ] = 0.03 + 0.001 * gauss(); }
   const p = core.clAutoPedestal( light, dark, w, h );
   assert.ok( p > 0.0025 && p < 0.0045, "pedestal " + p );
   assert.ok( Math.abs( p * 65535 - Math.round( p * 65535 ) ) < 1e-6, "whole 16-bit steps" );
   const out = core.clSubtractDark( light, dark, p );
   assert.ok( out.filter( v => v === 0 ).length < 0.002 * w * h );
   assert.equal( core.clAutoPedestal( Float32Array.from( [ 0.5, 0.6 ] ), Float32Array.from( [ 0.1, 0.1 ] ), 2, 1 ), 0 );
} );

test( "clCfaPattern accepts the four Bayer patterns from a property or a FITS keyword value", () =>
{
   assert.equal( core.clCfaPattern( "RGGB" ), "RGGB" );
   assert.equal( core.clCfaPattern( "'gbrg'" ), "GBRG" );
   assert.equal( core.clCfaPattern( " BGGR " ), "BGGR" );
   assert.equal( core.clCfaPattern( "XTRANS" ), "" );
   assert.equal( core.clCfaPattern( undefined ), "" );
} );

/** A dark-subtracted RGGB plane: flat sky with Gaussian noise. */
function bayerSky( w, h, seed )
{
   let s = seed;
   const gauss = () => { s = ( s * 16807 ) % 2147483647; const u = s / 2147483647; s = ( s * 16807 ) % 2147483647; const v = s / 2147483647;
                         return Math.sqrt( -2 * Math.log( Math.max( u, 1e-12 ) ) ) * Math.cos( 2 * Math.PI * v ); };
   return Float32Array.from( { length: w * h }, () => 0.002 + 0.0003 * gauss() );
}

test( "clCosmeticCfa replaces an isolated hot photosite with its same-colour neighbours, like WBPP's cosmetic correction", () =>
{
   const w = 64, h = 64, plane = bayerSky( w, h, 7 );
   plane[ 20 * w + 30 ] += 0.01;   // a red photosite left over by the dark (RGGB: even row, even column)
   plane[ 41 * w + 11 ] += 0.05;   // a blue one
   const before = Float32Array.from( plane );
   const out = core.clCosmeticCfa( plane, w, h );
   assert.equal( out.corrected, 2 );
   assert.ok( out.plane[ 20 * w + 30 ] < 0.0035 && out.plane[ 41 * w + 11 ] < 0.0035 );
   assert.deepEqual( Array.from( plane ), Array.from( before ), "input unchanged" );
} );

test( "clCosmeticCfa leaves real light alone: a sharp spot covers neighbouring photosites of the other colours", () =>
{
   const w = 64, h = 64, plane = bayerSky( w, h, 9 );
   // an in-focus firefly point (FWHM about 1.5 px) seen through the Bayer filter: G strong, R clear, B weak
   // RGGB: R at (even, even), B at (odd, odd), G elsewhere
   const gain = ( x, y ) => ( ( y % 2 === 0 ) !== ( x % 2 === 0 ) ) ? 1 : ( y % 2 === 0 ? 0.5 : 0.1 );
   [ [ 33, 32 ], [ 20, 20 ] ].forEach( ( [ cx, cy ] ) =>   // centred on a green and on a red photosite
   {
      for ( let y = cy - 4; y <= cy + 4; ++y )
         for ( let x = cx - 4; x <= cx + 4; ++x )
            plane[ y * w + x ] += 0.05 * gain( x, y ) * Math.exp( -( ( x - cx ) ** 2 + ( y - cy ) ** 2 ) / ( 2 * 0.65 * 0.65 ) );
   } );
   const out = core.clCosmeticCfa( plane, w, h );
   assert.equal( out.corrected, 0 );
   assert.deepEqual( Array.from( out.plane ), Array.from( plane ) );
} );

test( "clCosmeticCfa does not touch plain noise", () =>
{
   const w = 128, h = 128, plane = bayerSky( w, h, 13 );
   assert.equal( core.clCosmeticCfa( plane, w, h ).corrected, 0 );
} );

test( "clCosmeticCfa also fills a photosite over-subtracted by the dark (a black hole in a bright firefly)", () =>
{
   const w = 64, h = 64, plane = bayerSky( w, h, 17 );
   for ( let y = 20; y < 44; ++y )
      for ( let x = 20; x < 44; ++x )
         plane[ y * w + x ] += 0.02;   // a flat out-of-focus firefly
   plane[ 31 * w + 30 ] = 0;         // a hot pixel of the dark, cooler in this frame: clipped at 0
   const out = core.clCosmeticCfa( plane, w, h );
   assert.equal( out.corrected, 1 );
   assert.ok( out.plane[ 31 * w + 30 ] > 0.02 );
} );

test( "clCosmeticCfa leaves a bright hit over several photosites whole (for the detection), not only its weaker part", () =>
{
   const w = 64, h = 64, plane = bayerSky( w, h, 19 );
   plane[ 30 * w + 30 ] += 0.1;     // a bright hit on a red photosite ...
   plane[ 30 * w + 31 ] += 0.004;   // ... spilling a little into the green one beside it (13 sigma, 4% of the peak)
   const out = core.clCosmeticCfa( plane, w, h );
   assert.equal( out.plane[ 30 * w + 30 ], plane[ 30 * w + 30 ] );
} );
