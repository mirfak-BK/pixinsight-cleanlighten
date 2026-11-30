// ----------------------------------------------------------------------------
// CleanLighten-Engine.js - reads the frames, rejects defects, builds the
// lighten composite and saves it.
// ----------------------------------------------------------------------------

const CL_TITLE = "CleanLighten";
const CL_VERSION = "1.4.0";
const CL_READ_HINTS = "";                 // camera raw files are read with the user's RAW preferences
const CL_OUTPUT_SUFFIX = "_lighten";
const CL_MAP_SUFFIX = "_rejected";
const CL_SECOND_SUFFIX = "_second";
const CL_OUTPUT_FORMATS = { ".xisf": 32, ".fit": 32, ".fits": 32, ".fts": 32, ".tif": 16, ".tiff": 16 };

class ClParameters
{
   files = [];
   outputPath = "";
   defectSize = CL_DEFAULTS.defectSize;
   kSigma = CL_DEFAULTS.kSigma;
   sharpness = CL_DEFAULTS.sharpness;
   maxArea = CL_DEFAULTS.maxArea;
   drift = CL_DEFAULTS.drift;
   hotPixels = CL_DEFAULTS.hotPixels;
   hotFraction = CL_DEFAULTS.hotFraction;
   darkFiles = [];                        // none: no dark; one: a master dark; several: integrated first
   saveMasterDark = false;                // write the master dark integrated from several darks
   saveMap = false;
   saveSecond = false;                    // also write the composite of the second-brightest values
   openResult = true;
   language = "";                         // unattended runs only (--lang)
}

/** Validates parameters before any file is read; throws with a clear message. */
function clValidate( p )
{
   if ( p.files.length < 1 )
      throw new Error( "No input frames given." );
   p.files.concat( p.darkFiles ).forEach( f => { if ( !File.exists( f ) ) throw new Error( "File not found: " + f ); } );
   p.darkFiles.forEach( f => { if ( p.files.indexOf( f ) >= 0 ) throw new Error( "A file is both a frame and a dark: " + f ); } );
   clRadiusForSize( p.defectSize );
   if ( !( p.kSigma >= 2 && p.kSigma <= 50 ) )
      throw new Error( "The detection threshold must be from 2 to 50 sigma: " + p.kSigma );
   if ( !( p.sharpness >= 1 && p.sharpness <= 100 ) )
      throw new Error( "The sharpness must be from 1 to 100: " + p.sharpness );
   if ( !( Number.isInteger( p.maxArea ) && p.maxArea >= 0 && p.maxArea <= 1000 ) )
      throw new Error( "The maximum defect area must be an integer from 0 (automatic) to 1000: " + p.maxArea );
   if ( !( Number.isInteger( p.drift ) && p.drift >= 0 && p.drift <= 50 ) )
      throw new Error( "The star drift must be an integer from 0 to 50 pixels: " + p.drift );
   if ( !( p.hotFraction > 0 && p.hotFraction <= 1 ) )
      throw new Error( "The hot pixel fraction must be above 0 and at most 1: " + p.hotFraction );
   const output = p.outputPath || clDefaultOutputPath( p.files[ 0 ] );
   if ( !( clOutputExtension( output ) in CL_OUTPUT_FORMATS ) )
      throw new Error( "The output file must be " + Object.keys( CL_OUTPUT_FORMATS ).join( ", " ) + ": " + output );
   if ( p.files.indexOf( output ) >= 0 || p.darkFiles.indexOf( output ) >= 0 )
      throw new Error( "The output would overwrite an input frame: " + output );
}

function clOutputExtension( path )
{
   return File.extractExtension( path ).toLowerCase();
}

function clDefaultOutputPath( firstFile )
{
   return File.extractDrive( firstFile ) + File.extractDirectory( firstFile ) + "/" +
          File.extractName( firstFile ) + CL_OUTPUT_SUFFIX + ".xisf";
}

/** The second-brightest composite: next to the output, in its format. */
function clSecondPath( outputPath )
{
   return File.extractDrive( outputPath ) + File.extractDirectory( outputPath ) + "/" +
          File.extractName( outputPath ) + CL_SECOND_SUFFIX + File.extractExtension( outputPath );
}

function clMapPath( outputPath )
{
   return File.extractDrive( outputPath ) + File.extractDirectory( outputPath ) + "/" +
          File.extractName( outputPath ) + CL_MAP_SUFFIX + ".xisf";
}

/** Reads an image file as 32-bit float planes (nominal channels only, no alpha). */
function clReadImage( filePath )
{
   const suffix = File.extractExtension( filePath ).toLowerCase();
   const format = new FileFormat( suffix, true/*toRead*/, false/*toWrite*/ );
   if ( format.isNull )
      throw new Error( "No installed file format can read '" + suffix + "' files: " + filePath );
   const instance = new FileFormatInstance( format );
   if ( instance.isNull )
      throw new Error( "Unable to instantiate file format: " + format.name );
   const descriptions = instance.open( filePath, CL_READ_HINTS );
   if ( !descriptions || descriptions.length < 1 )
      throw new Error( "Unable to open file: " + filePath );
   const image = new Image( 1, 1, 1, ColorSpace.Gray, 32, PixelSampleType.Float );
   try
   {
      if ( !instance.readImage( image ) )
         throw new Error( "Unable to read file: " + filePath );
      const rect = new Rect( 0, 0, image.width, image.height );
      const planes = [];
      for ( let c = 0; c < image.numberOfNominalChannels; ++c )
      {
         const plane = new Float32Array( image.width * image.height );
         image.getSamples( plane, rect, c );
         planes.push( plane );
      }
      return { width: image.width, height: image.height, planes: planes,
               keywords: format.canStoreKeywords ? instance.keywords : [] };
   }
   finally
   {
      instance.close();
      image.free();
   }
}

/** Writes planes in the format of the file extension (32-bit float, or 16-bit integer TIFF). */
function clWriteImage( filePath, planes, width, height, keywords, historyLines )
{
   const extension = clOutputExtension( filePath );
   const bits = CL_OUTPUT_FORMATS[ extension ];
   const isFloat = bits === 32;
   const channels = planes.length;
   const image = new Image( width, height, channels, ( channels === 3 ) ? ColorSpace.RGB : ColorSpace.Gray,
                            bits, isFloat ? PixelSampleType.Float : PixelSampleType.Integer );
   try
   {
      const rect = new Rect( 0, 0, width, height );
      planes.forEach( ( plane, c ) =>
         image.setSamples( isFloat ? plane : plane.map( v => Math.min( 1, Math.max( 0, v ) ) ), rect, c ) );
      const format = new FileFormat( extension, false/*toRead*/, true/*toWrite*/ );
      if ( format.isNull )
         throw new Error( "No installed file format can write '" + extension + "' files." );
      const instance = new FileFormatInstance( format );
      if ( instance.isNull || !instance.create( filePath, "" ) )
         throw new Error( "Error creating output file: " + filePath );
      try
      {
         const description = new ImageDescription;
         description.bitsPerSample = bits;
         description.ieeefpSampleFormat = isFloat;
         if ( !instance.setOptions( description ) )
            throw new Error( "Unable to set output file options: " + filePath );
         if ( format.canStoreKeywords )
            instance.keywords = keywords.concat( historyLines.map( t => new FITSKeyword( "HISTORY", "", t ) ) );
         if ( !instance.writeImage( image ) )
            throw new Error( "Error writing output file: " + filePath );
      }
      finally
      {
         instance.close();
      }
   }
   finally
   {
      image.free();
   }
}

function clCheckAbort()
{
   CoreApplication.processEvents();
   if ( console.abortRequested )
      throw new Error( "Aborted by the user." );
}

/** Loads frames on demand and keeps only the ones still needed (previous, current, next). */
class ClFrameCache
{
   /** @param {function(string)} read  returns { width, height, planes, keywords } for a file */
   constructor( files, width, height, channels, read )
   {
      this.files = files;
      this.read = read;
      this.width = width;
      this.height = height;
      this.channels = channels;
      this.frames = new Map();
   }

   get( index )
   {
      if ( !this.frames.has( index ) )
      {
         const path = this.files[ index ];
         const image = this.read( path );
         if ( image.width !== this.width || image.height !== this.height || image.planes.length !== this.channels )
            throw new Error( format( "All frames must have the same size and channels: %s is %d x %d x %d, expected %d x %d x %d",
                                     path, image.width, image.height, image.planes.length, this.width, this.height, this.channels ) );
         this.frames.set( index, { planes: image.planes, detection: clDetectionPlane( image.planes ) } );
      }
      return this.frames.get( index );
   }

   keepOnly( indices )
   {
      [ ...this.frames.keys() ].filter( k => indices.indexOf( k ) < 0 ).forEach( k => this.frames.delete( k ) );
   }
}

function clDetectionOptions( frame, p, width, height )
{
   const radius = clRadiusForSize( p.defectSize );
   return { radius: radius, noise: clNoiseMapOf( frame.planes, width, height, clNoiseLag( radius ) ), kSigma: p.kSigma,
            sharpness: p.sharpness, maxArea: clMaxArea( radius, p.maxArea ), drift: p.drift, channels: frame.planes };
}

/** Pass 1: hot pixels are sharp small defects found at the same position in most sampled frames. */
function clFindHotPixels( p, width, height, channels, read )
{
   const samples = clSampleIndices( p.files.length, CL_DEFAULTS.hotSampleFrames );
   const counts = new Uint16Array( width * height );
   const cache = new ClFrameCache( p.files, width, height, channels, read );
   samples.forEach( ( index, k ) =>
   {
      clCheckAbort();
      console.writeln( format( "Hot pixel search %d/%d: %s", k + 1, samples.length, File.extractNameAndExtension( p.files[ index ] ) ) );
      const frame = cache.get( index );
      clFindDefects( frame.detection, width, height, clDetectionOptions( frame, p, width, height ), [], null )
         .mask.forEach( ( m, i ) => { counts[ i ] += m; } );
      cache.keepOnly( [] );
   } );
   const radius = clRadiusForSize( p.defectSize );
   const hotCores = clHotMask( counts, samples.length, p.hotFraction );
   const mask = clDilate( hotCores, width, height, radius > 0 ? 1 : 0 );
   const hot = clCountRegions( hotCores, width, height );
   console.writeln( format( "Hot pixels: %d (in at least %.0f%% of %d sampled frames)", hot, 100 * p.hotFraction, samples.length ) );
   return { mask: mask, count: hot, samples: samples.length };
}

/** Pass 2: per frame cosmic ray rejection and maximum. */
function clStackFrames( p, width, height, channels, hotMask, read )
{
   const stack = clCreateStack( width, height, channels, p.saveSecond );
   const cache = new ClFrameCache( p.files, width, height, channels, read );
   const n = p.files.length;
   let cosmicRegions = 0, keptLarge = 0, keptNeighbour = 0;
   for ( let k = 0; k < n; ++k )
   {
      clCheckAbort();
      const neighbourIndices = [ k - 1, k + 1 ].filter( j => j >= 0 && j < n );
      cache.keepOnly( [ k ].concat( neighbourIndices ) );
      const frame = cache.get( k );
      const neighbours = neighbourIndices.map( j => cache.get( j ).detection );
      const d = clFindDefects( frame.detection, width, height, clDetectionOptions( frame, p, width, height ), neighbours, hotMask );
      const defects = clDilate( d.mask, width, height, clMaskGrowth( clRadiusForSize( p.defectSize ) ) );
      clAccumulate( stack, frame.planes, clUnion( defects, hotMask ) );
      clRepairInto( stack, frame.planes, defects, hotMask );
      cosmicRegions += d.defects;
      keptLarge += d.keptLarge;
      keptNeighbour += d.keptNeighbour;
      console.writeln( format( "%d/%d %s: %d cosmic ray(s) removed, %d large object(s) and %d persistent object(s) kept",
                               k + 1, n, File.extractNameAndExtension( p.files[ k ] ), d.defects, d.keptLarge, d.keptNeighbour ) );
   }
   return { stack: stack, cosmicRegions: cosmicRegions, keptLarge: keptLarge, keptNeighbour: keptNeighbour };
}

/**
 * Builds the cleaned lighten composite and writes it.
 * @param {ClParameters} p
 * @returns {object} summary for the dialog / JSON report
 */
function clRun( p )
{
   clValidate( p );
   const output = p.outputPath || clDefaultOutputPath( p.files[ 0 ] );
   const start = Date.now();
   console.show();
   console.abortEnabled = true;
   try
   {
      console.writeln( "<end><cbr><br>* " + CL_TITLE + " " + CL_VERSION + ": " + p.files.length + " frame(s)" );
      const dark = clPrepareDark( p, output );
      const read = dark ? ( f => dark.reader.read( f ) ) : clReadImage;
      const first = read( p.files[ 0 ] );
      const width = first.width, height = first.height, channels = first.planes.length;
      const radius = clRadiusForSize( p.defectSize );
      // with a dark, hot pixels are subtracted and the rest corrected on the CFA data (clCosmeticCfa):
      // the hot pixel search would only read up to 24 frames a second time
      const hot = ( p.hotPixels && p.files.length >= 2 && !dark ) ? clFindHotPixels( p, width, height, channels, read ) : null;
      const stacked = clStackFrames( p, width, height, channels, hot ? hot.mask : null, read );
      const done = clFinishStack( stacked.stack, radius );
      const history = [
         format( "%s %s: lighten composite of %d frames", CL_TITLE, CL_VERSION, p.files.length ),
         format( "%s: defect size %d px, %.1f sigma, sharpness %.1f, max area %d px, drift %d px, hot pixels %s",
                 CL_TITLE, p.defectSize, p.kSigma, p.sharpness, clMaxArea( radius, p.maxArea ), p.drift,
                 hot ? format( "%d", hot.count ) : "off" ),
         format( "%s: %d cosmic ray(s) removed, %d pixel(s) filled", CL_TITLE, stacked.cosmicRegions, done.filled )
      ].concat( dark ? [ format( "%s: dark subtracted (%s), pedestal %d DN, %s", CL_TITLE,
                                 dark.master.integrated ? format( "%d dark frames integrated", dark.master.frames ) : "master dark",
                                 Math.round( dark.reader.pedestal * 65535 ), dark.reader.pattern ? "demosaiced (VNG, " + dark.reader.pattern + ")" : "monochrome" ),
                         format( "%s: %d isolated hot photosite(s) corrected after the dark (%d sigma)", CL_TITLE, dark.reader.cosmeticPixels, CL_COSMETIC_SIGMAS ) ] : [] );
      clWriteImage( output, done.planes, width, height, first.keywords, history );
      console.writeln( "Written: " + output );
      const secondOutput = p.saveSecond ? clSecondPath( output ) : "";
      if ( p.saveSecond )
      {
         clWriteImage( secondOutput, done.second, width, height, first.keywords,
                       history.concat( [ format( "%s: second-brightest value of every pixel (the maximum left out)", CL_TITLE ) ] ) );
         console.writeln( "Written: " + secondOutput );
      }
      const mapOutput = p.saveMap ? clMapPath( output ) : "";
      if ( p.saveMap )
      {
         clWriteImage( mapOutput, [ done.rejected ], width, height, [], [ format( "%s: fraction of frames rejected per pixel", CL_TITLE ) ] );
         console.writeln( "Written: " + mapOutput );
      }
      return {
         tool: CL_TITLE, version: CL_VERSION, frames: p.files.length, width: width, height: height, channels: channels,
         defectSize: p.defectSize, kSigma: p.kSigma, sharpness: p.sharpness, maxArea: clMaxArea( radius, p.maxArea ),
         drift: p.drift, hotPixels: hot ? hot.count : -1, hotSamples: hot ? hot.samples : 0, hotByDark: !!dark,
         cosmicRegions: stacked.cosmicRegions, keptLarge: stacked.keptLarge, keptNeighbour: stacked.keptNeighbour,
         filled: done.filled, output: output, second: secondOutput, map: mapOutput,
         darkFrames: dark ? dark.master.frames : 0, pedestalDN: dark ? Math.round( dark.reader.pedestal * 65535 ) : 0,
         bayerPattern: dark ? dark.reader.pattern : "", masterDark: dark ? dark.savedPath : "",
         cosmeticPixels: dark ? dark.reader.cosmeticPixels : 0,
         seconds: ( Date.now() - start ) / 1000
      };
   }
   finally
   {
      console.abortEnabled = false;
   }
}

/** Loads the master dark (integrating several darks) and returns the dark-subtracting reader, or null. */
function clPrepareDark( p, output )
{
   if ( p.darkFiles.length === 0 )
      return null;
   clCheckAbort();
   const master = clLoadMasterDark( p.darkFiles );
   let savedPath = "";
   if ( p.saveMasterDark && master.integrated )
   {
      savedPath = clMasterDarkPath( output );
      clWriteImage( savedPath, [ master.plane ], master.width, master.height, [],
                    [ format( "%s: master dark, average of %d dark frames (winsorized sigma clipping %d/%d)",
                              CL_TITLE, master.frames, CL_DARK_SIGMA_LOW, CL_DARK_SIGMA_HIGH ) ] );
      console.writeln( "Written: " + savedPath );
   }
   return { master: master, reader: new ClDarkReader( master ), savedPath: savedPath };
}

/** HTML report of a summary in the current language. */
function clReportHtml( s )
{
   let html = format( clMsg( "resultHeader" ), s.frames, s.width, s.height, s.channels, s.seconds );
   html += format( clMsg( "resultCosmic" ), s.cosmicRegions, s.keptLarge, s.keptNeighbour );
   if ( s.hotPixels >= 0 )
      html += format( clMsg( "resultHot" ), s.hotPixels, s.hotSamples );
   else
      html += s.hotByDark ? clMsg( "resultHotDark" ) : clMsg( "resultHotOff" );
   if ( s.darkFrames > 0 )
      html += format( clMsg( "resultDark" ), s.darkFrames, s.pedestalDN, s.cosmeticPixels );
   if ( s.masterDark )
      html += format( clMsg( "writtenMasterDark" ), s.masterDark );
   html += format( clMsg( "written" ), s.output );
   if ( s.second )
      html += format( clMsg( "writtenSecond" ), s.second );
   if ( s.map )
      html += format( clMsg( "writtenMap" ), s.map );
   return html;
}
