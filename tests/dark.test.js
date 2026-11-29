"use strict";

const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const core = require( "../CleanLighten-Core.js" );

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
