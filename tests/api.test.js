"use strict";

// PixInsight 1.9.6 prints a deprecation warning for these properties; the file
// dialogs cannot be opened in a headless test, so the sources are checked.
const test = require( "node:test" );
const assert = require( "node:assert/strict" );
const fs = require( "node:fs" );
const path = require( "node:path" );

const DEPRECATED = [
   [ /\.fileNames\b/, "OpenFileDialog.fileNames (use filePaths)" ],
   [ /\.fileName\b/, "OpenFileDialog/SaveFileDialog.fileName (use filePath)" ],
   [ /(^|[^.\w])processEvents\s*\(/, "global processEvents() (use CoreApplication.processEvents())" ],
   [ /(^|[^.\w])jsArguments\b/, "global jsArguments (use Runtime.jsArguments)" ]
];

test( "the scripts use no deprecated PJSR properties", () =>
{
   const dir = path.join( __dirname, ".." );
   const problems = [];
   fs.readdirSync( dir ).filter( f => f.endsWith( ".js" ) ).forEach( f =>
   {
      fs.readFileSync( path.join( dir, f ), "utf8" ).split( "\n" ).forEach( ( line, i ) =>
      {
         const code = line.replace( /\/\/.*$/, "" );
         DEPRECATED.forEach( ( [ re, name ] ) => { if ( re.test( code ) ) problems.push( `${f}:${i + 1} ${name}` ); } );
      } );
   } );
   assert.deepEqual( problems, [] );
} );
