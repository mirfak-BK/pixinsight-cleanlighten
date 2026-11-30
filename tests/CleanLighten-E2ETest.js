// ----------------------------------------------------------------------------
// CleanLighten-E2ETest.js - end-to-end test in a headless PixInsight instance:
// builds the dialog in every language, writes synthetic RGB frames (16-bit
// TIFF, demosaic-like blur) with cosmic rays, hot pixels, drifting stars and
// a firefly trail, runs clRun and checks the written composite; then raw-like
// CFA frames with warm pixels and dark frames for the dark subtraction.
// Writes <system temp>/CleanLighten-e2e.txt
// N.B. never write a slash followed by an asterisk in a line comment.
// ----------------------------------------------------------------------------

#engine v8

#include <pjsr/utility/ScriptErrors.js>
#include "../CleanLighten-Core.js"
#include "../CleanLighten-Stack.js"
#include "../CleanLighten-Calibration.js"
#include "../CleanLighten-Strings.js"
#include "../CleanLighten-Engine.js"
#include "../CleanLighten-Dark.js"
#include "../CleanLighten-GUI.js"

const E2E_W = 200, E2E_H = 150, E2E_FRAMES = 6, E2E_BG = 0.06;
const E2E_COSMICS = [ [ 1, 150, 40, 1 ], [ 3, 60, 120, 0 ], [ 4, 170, 110, 2 ] ];   // frame, x, y, channel
const E2E_HOTS = [ [ 120, 20 ], [ 30, 130 ] ];
const E2E_TRAIL = { frame: 2, from: [ 20, 40 ], to: [ 110, 90 ] };
const E2E_STAR = [ 80, 20 ];

function e2eRandom( seed )
{
   let s = seed;
   return () => { s = ( s * 16807 ) % 2147483647; return s / 2147483647; };
}

const E2E_DEMOSAIC_KERNEL = [ [ 0.05, 0.1, 0.05 ], [ 0.1, 0.4, 0.1 ], [ 0.05, 0.1, 0.05 ] ];

function e2eBlur3( img, w, h )
{
   const out = new Float32Array( img.length );
   for ( let y = 0; y < h; ++y )
      for ( let x = 0; x < w; ++x )
      {
         let s = 0;
         for ( let dy = -1; dy <= 1; ++dy )
            for ( let dx = -1; dx <= 1; ++dx )
               s += E2E_DEMOSAIC_KERNEL[ dy + 1 ][ dx + 1 ] * img[ Math.min( h - 1, Math.max( 0, y + dy ) ) * w + Math.min( w - 1, Math.max( 0, x + dx ) ) ];
         out[ y * w + x ] = s;
      }
   return out;
}

function e2eFrame( f, random )
{
   const w = E2E_W, h = E2E_H;
   return [ 0, 1, 2 ].map( c =>
   {
      const img = new Float32Array( w * h );
      for ( let i = 0; i < img.length; ++i )
         img[ i ] = E2E_BG + 0.012 * ( random() + random() + random() - 1.5 );
      for ( let y = 0; y < h; ++y )
         for ( let x = 0; x < w; ++x )
         {
            const sd = ( x - E2E_STAR[ 0 ] - f ) ** 2 + ( y - E2E_STAR[ 1 ] ) ** 2;
            img[ y * w + x ] += 0.5 * Math.exp( -sd / 1.2 );
            if ( f === E2E_TRAIL.frame )
            {
               const ax = E2E_TRAIL.from[ 0 ], ay = E2E_TRAIL.from[ 1 ];
               const dx = E2E_TRAIL.to[ 0 ] - ax, dy = E2E_TRAIL.to[ 1 ] - ay;
               const t = Math.max( 0, Math.min( 1, ( ( x - ax ) * dx + ( y - ay ) * dy ) / ( dx * dx + dy * dy ) ) );
               const d2 = ( x - ax - t * dx ) ** 2 + ( y - ay - t * dy ) ** 2;
               img[ y * w + x ] += ( c === 2 ? 0.1 : 0.5 ) * Math.exp( -d2 / 1.6 );   // yellow-green
            }
         }
      E2E_COSMICS.filter( k => k[ 0 ] === f && k[ 3 ] === c ).forEach( k => { img[ k[ 2 ] * w + k[ 1 ] ] += 1.0; } );
      E2E_HOTS.forEach( ( [ x, y ] ) => { img[ y * w + x ] += 0.8; } );
      return e2eBlur3( img, w, h ).map( v => Math.min( 1, v ) );
   } );
}

const E2E_CFA_BLACK = 0.03, E2E_CFA_SKY = 0.0008, E2E_CFA_NOISE = 0.0008, E2E_WARM = 0.004;
const E2E_CFA_COSMIC = [ 2, 101, 60 ];   // frame, x, y (a green photosite: x + y odd in RGGB)

/** Fixed sensor pattern: warm pixels on a grid (too faint to be found in one frame) and one hot pixel. */
function e2eSensorPattern()
{
   const pattern = new Float32Array( E2E_W * E2E_H );
   for ( let y = 10; y < E2E_H - 10; y += 13 )
      for ( let x = 10; x < E2E_W - 10; x += 17 )
         pattern[ y * E2E_W + x ] = E2E_WARM;
   pattern[ 75 * E2E_W + 150 ] = 0.3;
   return pattern;
}

function e2eCfaFrame( pattern, random, sky, cosmic )
{
   const img = new Float32Array( E2E_W * E2E_H );
   for ( let i = 0; i < img.length; ++i )
      img[ i ] = E2E_CFA_BLACK + sky + pattern[ i ] + E2E_CFA_NOISE * 2 * ( random() + random() + random() - 1.5 );
   if ( cosmic )
      img[ E2E_CFA_COSMIC[ 2 ] * E2E_W + E2E_CFA_COSMIC[ 1 ] ] += 0.5;
   return img;
}

/** Mean excess of the warm pixels over the median of the composite (max over channels). */
function e2eWarmExcess( planes )
{
   const det = clDetectionPlane( planes );
   const median = Float64Array.from( det ).sort()[ det.length >> 1 ];
   let sum = 0, n = 0;
   for ( let y = 10; y < E2E_H - 10; y += 13 )
      for ( let x = 10; x < E2E_W - 10; x += 17 )
      {
         sum += det[ y * E2E_W + x ] - median;
         ++n;
      }
   return sum / n;
}

function e2eDarkTests( dir, check )
{
   const random = e2eRandom( 777 );
   const pattern = e2eSensorPattern();
   const bayer = [ new FITSKeyword( "BAYERPAT", "'RGGB'", "Bayer CFA pattern" ) ];
   const lights = [], darks = [];
   for ( let f = 0; f < E2E_FRAMES; ++f )
   {
      lights.push( format( "%s/cfa_light_%02d.xisf", dir, f ) );
      clWriteImage( lights[ f ], [ e2eCfaFrame( pattern, random, E2E_CFA_SKY, f === E2E_CFA_COSMIC[ 0 ] ) ], E2E_W, E2E_H, bayer, [] );
   }
   for ( let f = 0; f < 3; ++f )
   {
      darks.push( format( "%s/cfa_dark_%02d.xisf", dir, f ) );
      clWriteImage( darks[ f ], [ e2eCfaFrame( pattern, random, 0, false ) ], E2E_W, E2E_H, bayer, [] );
   }
   const p = new ClParameters;
   p.files = lights;
   p.darkFiles = darks;
   p.saveMasterDark = true;
   p.outputPath = dir + "/dark_result.xisf";
   const s = clRun( p );
   check( s.darkFrames === 3 && s.bayerPattern === "RGGB" && s.channels === 3 && s.pedestalDN > 0,
          format( "dark subtracted and demosaiced (%d darks, %s, pedestal %d DN, %d channels)", s.darkFrames, s.bayerPattern, s.pedestalDN, s.channels ) );
   check( s.masterDark !== "" && File.exists( s.masterDark ), "master dark written: " + s.masterDark );
   const withDark = clReadImage( s.output );
   const q = new ClParameters;
   q.files = lights;
   q.outputPath = dir + "/nodark_result.xisf";
   const plain = clReadImage( clRun( q ).output );
   const excessDark = e2eWarmExcess( withDark.planes ), excessPlain = e2eWarmExcess( plain.planes );
   check( excessDark < 0.25 * excessPlain, format( "warm pixels removed by the dark (excess %.5f with, %.5f without)", excessDark, excessPlain ) );
   const det = clDetectionPlane( withDark.planes );
   const median = Float64Array.from( det ).sort()[ det.length >> 1 ];
   const atHot = det[ 75 * E2E_W + 150 ] - median, atCosmic = det[ E2E_CFA_COSMIC[ 2 ] * E2E_W + E2E_CFA_COSMIC[ 1 ] ] - median;
   check( atHot < 0.01 && atCosmic < 0.01, format( "hot pixel and cosmic ray gone after the dark (%.4f, %.4f)", atHot, atCosmic ) );
   // a single-photosite hit is already corrected on the CFA data (cosmetic correction) or found as a cosmic ray
   check( s.cosmicRegions + s.cosmeticPixels >= 1, format( "cosmic ray corrected or found in the CFA frames (%d corrected photosites, %d regions)", s.cosmeticPixels, s.cosmicRegions ) );
   let message = "";
   try
   {
      const r = new ClParameters;
      r.files = [ dir + "/frame_00.tif", dir + "/frame_01.tif" ];
      r.darkFiles = [ darks[ 0 ] ];
      r.outputPath = dir + "/bad.xisf";
      clRun( r );
   }
   catch ( x )
   {
      message = x.message;
   }
   check( /camera raw files or one-channel/.test( message ), "RGB frames with a dark give a clear error: " + message );
}

function e2eMain()
{
   const lines = [];
   let failures = 0;
   const check = ( ok, text ) => { lines.push( ( ok ? "PASS " : "FAIL " ) + text ); if ( !ok ) ++failures; };
   try
   {
      clLoadLanguageSetting();
      CL_LANGUAGES.forEach( language =>
      {
         clSetLanguage( language );
         const params = new ClParameters;
         const dialog = new ClDialog( params );
         dialog.collect();
         check( dialog.windowTitle === CL_TITLE && params.defectSize === CL_DEFAULTS.defectSize && params.kSigma === CL_DEFAULTS.kSigma &&
                params.hotPixels === true && params.files.length === 0, "dialog builds and collects defaults (" + language + ")" );
      } );
      clSetLanguage( "en" );

      const dir = File.systemTempDirectory + "/CleanLighten-e2e";
      if ( !File.directoryExists( dir ) )
         File.createDirectory( dir, true );
      const random = e2eRandom( 12345 );
      const files = [];
      for ( let f = 0; f < E2E_FRAMES; ++f )
      {
         const path = format( "%s/frame_%02d.tif", dir, f );
         clWriteImage( path, e2eFrame( f, random ), E2E_W, E2E_H, [], [] );
         files.push( path );
      }
      const frames = files.map( clReadImage );
      check( frames[ 0 ].planes.length === 3 && frames[ 0 ].width === E2E_W, "16-bit TIFF frames written and read back as RGB" );

      const p = new ClParameters;
      p.files = files;
      p.outputPath = dir + "/result.xisf";
      p.saveMap = true;
      p.saveSecond = true;
      console.beginLog();
      const s = clRun( p );
      const consoleText = console.endLog().toString();
      const deprecated = consoleText.split( "\n" ).filter( l => /deprecated/i.test( l ) );
      check( consoleText.length > 0 && deprecated.length === 0, "no deprecation warnings on the console" + ( deprecated.length ? ": " + deprecated[ 0 ] : "" ) );
      const out = clReadImage( s.output );
      const map = clReadImage( s.map );
      const at = ( planes, x, y ) => Math.max( planes[ 0 ][ y * E2E_W + x ], planes[ 1 ][ y * E2E_W + x ], planes[ 2 ][ y * E2E_W + x ] );
      const plainMax = ( x, y ) => Math.max.apply( null, frames.map( fr => at( fr.planes, x, y ) ) );
      const limit = E2E_BG + 0.03;
      E2E_COSMICS.forEach( k => check( at( out.planes, k[ 1 ], k[ 2 ] ) < limit && plainMax( k[ 1 ], k[ 2 ] ) > 0.2,
                                       format( "cosmic ray at %d,%d removed (%.3f, plain max %.3f)", k[ 1 ], k[ 2 ], at( out.planes, k[ 1 ], k[ 2 ] ), plainMax( k[ 1 ], k[ 2 ] ) ) ) );
      E2E_HOTS.forEach( ( [ x, y ] ) => check( at( out.planes, x, y ) < limit,
                                              format( "hot pixel at %d,%d removed (%.3f)", x, y, at( out.planes, x, y ) ) ) );
      let trailKept = 0, trailTotal = 0;
      for ( let t = 0; t <= 1.0001; t += 0.05 )
      {
         const x = Math.round( E2E_TRAIL.from[ 0 ] + t * ( E2E_TRAIL.to[ 0 ] - E2E_TRAIL.from[ 0 ] ) );
         const y = Math.round( E2E_TRAIL.from[ 1 ] + t * ( E2E_TRAIL.to[ 1 ] - E2E_TRAIL.from[ 1 ] ) );
         ++trailTotal;
         if ( at( out.planes, x, y ) >= at( frames[ E2E_TRAIL.frame ].planes, x, y ) - 1e-4 && map.planes[ 0 ][ y * E2E_W + x ] === 0 )
            ++trailKept;
      }
      check( trailKept === trailTotal, format( "firefly trail kept and never rejected (%d/%d points)", trailKept, trailTotal ) );
      // the second-brightest composite: next to the result, never above it, without the one-frame trail
      const second = File.exists( s.second ) ? clReadImage( s.second ) : null;
      let secondAbove = 0, trailInSecond = 0;
      if ( second !== null )
      {
         for ( let c = 0; c < 3; ++c )
            for ( let i = 0; i < E2E_W * E2E_H; ++i )
               if ( second.planes[ c ][ i ] > out.planes[ c ][ i ] + 1e-6 )
                  ++secondAbove;
         for ( let t = 0.1; t <= 0.9001; t += 0.1 )
         {
            const x = Math.round( E2E_TRAIL.from[ 0 ] + t * ( E2E_TRAIL.to[ 0 ] - E2E_TRAIL.from[ 0 ] ) );
            const y = Math.round( E2E_TRAIL.from[ 1 ] + t * ( E2E_TRAIL.to[ 1 ] - E2E_TRAIL.from[ 1 ] ) );
            if ( at( second.planes, x, y ) > E2E_BG + 0.1 )
               ++trailInSecond;
         }
      }
      check( second !== null && s.second.indexOf( "result_second.xisf" ) >= 0 && secondAbove === 0 && trailInSecond === 0,
             format( "second-brightest composite written (%s), never above the result (%d), without the one-frame trail (%d)", s.second, secondAbove, trailInSecond ) );
      let starKept = 0;
      for ( let f = 0; f < E2E_FRAMES; ++f )
         if ( at( out.planes, E2E_STAR[ 0 ] + f, E2E_STAR[ 1 ] ) >= at( frames[ f ].planes, E2E_STAR[ 0 ] + f, E2E_STAR[ 1 ] ) - 1e-4 )
            ++starKept;
      check( starKept === E2E_FRAMES, format( "star trail kept (%d/%d positions)", starKept, E2E_FRAMES ) );
      check( s.hotPixels === E2E_HOTS.length, "hot pixels found: " + s.hotPixels );
      check( s.cosmicRegions === E2E_COSMICS.length, "cosmic rays found: " + s.cosmicRegions );
      const known = E2E_COSMICS.map( k => [ k[ 1 ], k[ 2 ] ] ).concat( E2E_HOTS );
      const unexpected = [];
      for ( let y = 0; y < E2E_H; ++y )
         for ( let x = 0; x < E2E_W; ++x )
            if ( map.planes[ 0 ][ y * E2E_W + x ] > 0 && !known.some( ( [ kx, ky ] ) => Math.abs( kx - x ) <= 4 && Math.abs( ky - y ) <= 4 ) )
               unexpected.push( x + "," + y + "=" + map.planes[ 0 ][ y * E2E_W + x ].toFixed( 2 ) );
      check( unexpected.length === 0, "no rejections away from the defects: " + unexpected.slice( 0, 40 ).join( " " ) );
      lines.push( "summary: " + JSON.stringify( s ) );
      e2eDarkTests( dir, check );
   }
   catch ( x )
   {
      lines.push( "FAIL " + x.toString() + "\n" + ( x.stack || "" ) );
      ++failures;
   }
   lines.push( "RESULT: " + ( failures === 0 ? "PASS" : "FAIL" ) );
   File.writeTextFile( File.systemTempDirectory + "/CleanLighten-e2e.txt", lines.join( "\n" ) + "\n" );
}

e2eMain();
