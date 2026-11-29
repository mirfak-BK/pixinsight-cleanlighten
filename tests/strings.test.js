"use strict";

const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const fs = require( "node:fs" );
const path = require( "node:path" );
const strings = require( "../CleanLighten-Strings.js" );

const specifiers = s => ( s.match( /%[-+0-9.]*[sdfg]/g ) || [] );

test( "every message exists in English and Japanese with the same format specifiers", () =>
{
   const en = Object.keys( strings.CL_STRINGS.en ).sort();
   assert.deepEqual( Object.keys( strings.CL_STRINGS.ja ).sort(), en );
   for ( const key of en )
   {
      assert.ok( strings.CL_STRINGS.en[ key ].length > 0 && strings.CL_STRINGS.ja[ key ].length > 0, key );
      assert.deepEqual( specifiers( strings.CL_STRINGS.ja[ key ] ), specifiers( strings.CL_STRINGS.en[ key ] ), key );
   }
} );

test( "every message key used by the dialog and engine exists, and every message is used", () =>
{
   const used = new Set();
   for ( const f of [ "CleanLighten-GUI.js", "CleanLighten-Engine.js" ] )
   {
      const text = fs.readFileSync( path.join( __dirname, "..", f ), "utf8" );
      [ ...text.matchAll( /clMsg\( "([^"]+)" \)/g ) ].forEach( m => used.add( m[ 1 ] ) );
      for ( const list of text.matchAll( /CL_(?:LABEL|SIZE)_KEYS = \[([^\]]+)\]/g ) )
         list[ 1 ].match( /"([^"]+)"/g ).forEach( k => used.add( k.slice( 1, -1 ) ) );
   }
   for ( const key of used )
      assert.ok( key in strings.CL_STRINGS.en, "missing message " + key );
   for ( const key of Object.keys( strings.CL_STRINGS.en ) )
      assert.ok( used.has( key ), "unused message " + key );
} );

test( "English messages contain no Japanese characters", () =>
{
   for ( const [ key, text ] of Object.entries( strings.CL_STRINGS.en ) )
      assert.ok( !/[぀-ヿ一-鿿]/.test( text ), key );
} );

test( "clMsg follows the selected language and falls back to English", () =>
{
   assert.equal( strings.clLanguage(), "en" );
   assert.equal( strings.clSetLanguage( "ja" ), true );
   assert.equal( strings.clMsg( "close" ), strings.CL_STRINGS.ja.close );
   assert.equal( strings.clSetLanguage( "fr" ), false );
   assert.equal( strings.clMsg( "missing-key" ), "missing-key" );
   strings.clSetLanguage( "en" );
   assert.equal( strings.clMsg( "close" ), strings.CL_STRINGS.en.close );
} );
