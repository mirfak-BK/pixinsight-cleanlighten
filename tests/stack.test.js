"use strict";

const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const stackLib = require( "../CleanLighten-Stack.js" );

const W = 5, H = 4;
const plane = v => new Float32Array( W * H ).fill( v );

test( "the second-brightest composite keeps the value below the maximum of every pixel", () =>
{
   const stack = stackLib.clCreateStack( W, H, 1, true );
   [ 0.2, 0.5, 0.3 ].forEach( v => stackLib.clAccumulate( stack, [ plane( v ) ], null ) );
   const done = stackLib.clFinishStack( stack, 0 );
   assert.ok( Math.abs( done.planes[ 0 ][ 7 ] - 0.5 ) < 1e-6 );
   assert.ok( Math.abs( done.second[ 0 ][ 7 ] - 0.3 ) < 1e-6 );
} );

test( "an unintended light point in one frame is in the maximum but not in the second-brightest composite", () =>
{
   const stack = stackLib.clCreateStack( W, H, 3, true );
   const frames = [ 0.1, 0.12, 0.11 ].map( v => [ plane( v ), plane( v ), plane( v ) ] );
   frames[ 1 ].forEach( p => { p[ 2 * W + 2 ] = 0.9; } );   // a light point left in one frame
   frames.forEach( f => stackLib.clAccumulate( stack, f, null ) );
   const done = stackLib.clFinishStack( stack, 0 );
   assert.ok( Math.abs( done.planes[ 1 ][ 2 * W + 2 ] - 0.9 ) < 1e-6 );
   assert.ok( Math.abs( done.second[ 1 ][ 2 * W + 2 ] - 0.11 ) < 1e-6 );
} );

test( "excluded pixels and repaired values take part in the second-brightest composite like in the maximum", () =>
{
   const stack = stackLib.clCreateStack( W, H, 1, true );
   const exclude = new Uint8Array( W * H );
   exclude[ 6 ] = 1;
   stackLib.clAccumulate( stack, [ plane( 0.4 ) ], null );
   const hit = plane( 0.2 );
   hit[ 6 ] = 0.95;
   stackLib.clAccumulate( stack, [ hit ], exclude );         // the hit is skipped ...
   stackLib.clRepairInto( stack, [ hit ], exclude, null );   // ... and repaired from its surroundings (0.2)
   const done = stackLib.clFinishStack( stack, 0 );
   assert.ok( Math.abs( done.planes[ 0 ][ 6 ] - 0.4 ) < 1e-6 );
   assert.ok( Math.abs( done.second[ 0 ][ 6 ] - 0.2 ) < 1e-6 );
} );

test( "with a single value the second-brightest composite falls back to the maximum, and hot pixels are filled", () =>
{
   const stack = stackLib.clCreateStack( W, H, 1, true );
   const hot = new Uint8Array( W * H );
   hot[ 12 ] = 1;
   stackLib.clAccumulate( stack, [ plane( 0.3 ) ], hot );
   const done = stackLib.clFinishStack( stack, 0 );
   assert.ok( Math.abs( done.second[ 0 ][ 3 ] - 0.3 ) < 1e-6, "one frame: the maximum" );
   assert.ok( Math.abs( done.second[ 0 ][ 12 ] - 0.3 ) < 1e-6, "hot pixel filled" );
} );

test( "without the option no second planes are kept", () =>
{
   const stack = stackLib.clCreateStack( W, H, 1 );
   stackLib.clAccumulate( stack, [ plane( 0.3 ) ], null );
   assert.equal( stack.second, null );
   assert.equal( stackLib.clFinishStack( stack, 0 ).second, null );
} );
