"use strict";

// PixInsight 1.9.6 prints a deprecation warning for these; the file dialogs
// cannot be opened in a headless test, so the sources are checked instead:
// the scripts in this folder and the PixInsight test scripts under tests/.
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

function pjsrFiles( dir, recurse )
{
   return fs.readdirSync( dir, { withFileTypes: true } ).flatMap( e =>
   {
      const p = path.join( dir, e.name );
      if ( e.isDirectory() )
         return recurse ? pjsrFiles( p, true ) : [];
      return ( e.name.endsWith( ".js" ) && !e.name.endsWith( ".test.js" ) ) ? [ p ] : [];
   } );
}

test( "the scripts use no deprecated PJSR properties", () =>
{
   const root = path.join( __dirname, ".." );
   const problems = [];
   pjsrFiles( root, false ).concat( pjsrFiles( __dirname, true ) ).forEach( file =>
   {
      fs.readFileSync( file, "utf8" ).split( "\n" ).forEach( ( line, i ) =>
      {
         const code = line.replace( /\/\/.*$/, "" );
         DEPRECATED.forEach( ( [ re, name ] ) => { if ( re.test( code ) ) problems.push( `${path.relative( root, file )}:${i + 1} ${name}` ); } );
      } );
   } );
   assert.deepEqual( problems, [] );
} );
