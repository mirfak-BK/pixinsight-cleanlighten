// ----------------------------------------------------------------------------
// PixInsight JavaScript Runtime API - PJSR Version 2.0
// ----------------------------------------------------------------------------
// CleanLighten.js
//
// Lighten (maximum) composite that rejects cosmic rays and hot pixels but keeps
// firefly trails, meteors and star trails.
//
// Interactive: run the script and use the dialog.
// Unattended:  -r="CleanLighten.js,--out=<file>[,--size=1|3|5][,--sigma=<k>][,--sharp=<s>][,--area=<px>]
//                 [,--drift=<px>][,--hot=on|off][,--hot-frac=<f>][,--dark=<file>]...[,--save-dark][,--second][,--map]
//                 [,--lang=en|ja],<frame>,<frame>,..."
//              --dark may be repeated: one file is a master dark, several are integrated.
//              A JSON summary is written to <out>.json (errors to <out>.error.txt).
// N.B. never write a slash followed by an asterisk in a line comment.
// ----------------------------------------------------------------------------

#engine v8

#feature-id    CleanLighten : Utilities > CleanLighten

#feature-info  Lighten (maximum) composite without cosmic rays and hot pixels. \
               Firefly trails, meteors and star trails are kept.

CoreApplication.ensureMinimumVersion( 1, 9, 6 );

#include <pjsr/utility/ScriptErrors.js>

#include "CleanLighten-Core.js"
#include "CleanLighten-Stack.js"
#include "CleanLighten-Calibration.js"
#include "CleanLighten-Strings.js"
#include "CleanLighten-Engine.js"
#include "CleanLighten-Dark.js"
#include "CleanLighten-GUI.js"

const CL_OPTION_PATTERN = /^--(out|size|sigma|sharp|area|drift|hot|hot-frac|dark|lang)=(.*)$/;

function clParseInteger( text, name )
{
   const value = Number( text );
   if ( !Number.isInteger( value ) )
      throw new Error( "--" + name + " must be an integer: " + text );
   return value;
}

/** Parses unattended arguments into ClParameters. */
function clParseArguments( args )
{
   const p = new ClParameters;
   p.openResult = false;
   for ( const a of args )
   {
      if ( a === "--map" || a === "--save-dark" || a === "--second" )
      {
         if ( a === "--map" )
            p.saveMap = true;
         else if ( a === "--second" )
            p.saveSecond = true;
         else
            p.saveMasterDark = true;
         continue;
      }
      const m = a.match( CL_OPTION_PATTERN );
      if ( !m )
      {
         if ( a.startsWith( "--" ) )
            throw new Error( "Unknown option: " + a + " (use --out=, --size=, --sigma=, --sharp=, --area=, --drift=, --hot=on|off, --hot-frac=, --dark=, --save-dark, --second, --map, --lang=en|ja)" );
         p.files.push( a );
         continue;
      }
      const value = m[ 2 ];
      switch ( m[ 1 ] )
      {
      case "out": p.outputPath = value; break;
      case "size": p.defectSize = clParseInteger( value, "size" ); break;
      case "sigma": p.kSigma = parseFloat( value ); break;
      case "sharp": p.sharpness = parseFloat( value ); break;
      case "area": p.maxArea = clParseInteger( value, "area" ); break;
      case "drift": p.drift = clParseInteger( value, "drift" ); break;
      case "hot-frac": p.hotFraction = parseFloat( value ); break;
      case "dark": p.darkFiles.push( value ); break;
      case "hot":
         if ( value !== "on" && value !== "off" )
            throw new Error( "--hot must be on or off: " + a );
         p.hotPixels = value === "on";
         break;
      default:
         if ( CL_LANGUAGES.indexOf( value ) < 0 )
            throw new Error( "--lang must be one of " + CL_LANGUAGES.join( ", " ) + ": " + a );
         p.language = value;
      }
   }
   return p;
}

function clUnattended( args )
{
   const outArg = args.map( a => a.match( /^--out=(.*)$/ ) ).filter( m => m )[ 0 ];
   const firstFrame = args.filter( a => !a.startsWith( "--" ) )[ 0 ];
   const report = outArg ? outArg[ 1 ] : ( firstFrame ? clDefaultOutputPath( firstFrame ) : File.systemTempDirectory + "/CleanLighten.xisf" );
   const jsonFile = report + ".json", errorFile = report + ".error.txt";
   [ jsonFile, errorFile ].forEach( f => { if ( File.exists( f ) ) File.remove( f ); } );
   try
   {
      const params = clParseArguments( args );
      clSetLanguage( params.language || "en" );
      const summary = clRun( params );
      File.writeTextFile( jsonFile, JSON.stringify( summary, null, 2 ) + "\n" );
   }
   catch ( x )
   {
      File.writeTextFile( errorFile, x.toString() + "\n" + ( x.stack || "" ) );
   }
}

function clMain()
{
   // Runtime.jsArguments replaces the deprecated global (PixInsight 1.9.6 is required above)
   const args = Runtime.jsArguments || [];
   if ( args.length > 0 )
   {
      clUnattended( args );
      return;
   }
   try
   {
      clLoadLanguageSetting();
      const params = new ClParameters;
      // a language change closes the dialog and builds it again with the same parameters
      for ( ;; )
      {
         const dialog = new ClDialog( params );
         dialog.execute();
         if ( !dialog.relaunch )
            break;
      }
   }
   catch ( x )
   {
      ScriptErrors.report( x, true/*interactive*/, CL_TITLE );
   }
}

clMain();
