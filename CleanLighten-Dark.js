// ----------------------------------------------------------------------------
// CleanLighten-Dark.js - dark subtraction like WBPP: the frames are read as
// raw CFA data, the master dark is subtracted with a pedestal, and the result
// is demosaiced (VNG) before the defects are searched.
//
// Hot photosites that the dark does not remove completely (a frame a little
// warmer than the dark) are then corrected like WBPP's cosmetic correction
// (clCosmeticCfa, CleanLighten-Calibration.js).
//
// Dark frames are integrated like WBPP's master dark (average, winsorized
// sigma clipping 4/3, no normalization); a single dark file is used as the
// master dark as it is (for example a WBPP master dark).
// ----------------------------------------------------------------------------

const CL_RAW_CFA_HINTS = "non-interactive raw cfa";
const CL_DARK_INTEGRATION_HINTS = "fits-keywords normalize only-first-image raw cfa use-roworder-keywords signed-is-physical";
const CL_CFA_PROPERTY = "PCL:CFASourcePattern";
const CL_BAYER_KEYWORD = "BAYERPAT";
const CL_MASTER_DARK_SUFFIX = "_masterDark";
const CL_DARK_SIGMA_LOW = 4;
const CL_DARK_SIGMA_HIGH = 3;

/** Reads a file as one raw CFA (or monochrome) plane with its Bayer pattern ("" when none). */
function clReadCfa( filePath )
{
   const suffix = File.extractExtension( filePath ).toLowerCase();
   const format = new FileFormat( suffix, true/*toRead*/, false/*toWrite*/ );
   if ( format.isNull )
      throw new Error( "No installed file format can read '" + suffix + "' files: " + filePath );
   const instance = new FileFormatInstance( format );
   if ( instance.isNull || !instance.open( filePath, CL_RAW_CFA_HINTS ) )
      throw new Error( "Unable to open file: " + filePath );
   const image = new Image( 1, 1, 1, ColorSpace.Gray, 32, PixelSampleType.Float );
   try
   {
      if ( !instance.readImage( image ) )
         throw new Error( "Unable to read file: " + filePath );
      if ( image.numberOfNominalChannels !== 1 )
         throw new Error( "With a dark, the frames must be camera raw files or one-channel (CFA or monochrome) images: " + filePath );
      const plane = new Float32Array( image.width * image.height );
      image.getSamples( plane, new Rect( 0, 0, image.width, image.height ), 0 );
      const keywords = format.canStoreKeywords ? instance.keywords : [];
      return { width: image.width, height: image.height, plane: plane, keywords: keywords,
               pattern: clCfaPatternOf( format, instance, keywords ) };
   }
   finally
   {
      instance.close();
      image.free();
   }
}

function clCfaPatternOf( format, instance, keywords )
{
   if ( format.canStoreImageProperties && format.supportsViewProperties )
   {
      const ids = instance.imageProperties.map( p => p[ 0 ] );
      if ( ids.indexOf( CL_CFA_PROPERTY ) >= 0 )
      {
         const pattern = clCfaPattern( instance.readImageProperty( CL_CFA_PROPERTY ) );
         if ( pattern )
            return pattern;
      }
   }
   const keyword = keywords.filter( k => k.name === CL_BAYER_KEYWORD )[ 0 ];
   return keyword ? clCfaPattern( keyword.strippedValue ) : "";
}

/** Integrates dark frames into a master dark plane (ImageIntegration, WBPP settings). */
function clIntegrateDarks( files )
{
   console.writeln( format( "Integrating %d dark frames", files.length ) );
   const P = new ImageIntegration;
   P.images = files.map( f => [ true, f, "", "" ] );
   P.inputHints = CL_DARK_INTEGRATION_HINTS;
   P.overrideImageType = true;
   P.imageType = 2;                      // dark
   P.combination = ImageIntegration.Average;
   P.weightMode = ImageIntegration.DontCare;
   P.normalization = ImageIntegration.NoNormalization;
   P.rejection = ImageIntegration.WinsorizedSigmaClip;
   P.rejectionNormalization = ImageIntegration.NoRejectionNormalization;
   P.sigmaLow = CL_DARK_SIGMA_LOW;
   P.sigmaHigh = CL_DARK_SIGMA_HIGH;
   P.generateRejectionMaps = false;
   P.generateDrizzleData = false;
   P.evaluateSNR = false;
   P.closePreviousImages = false;
   P.useCache = false;
   P.noGUIMessages = true;
   P.showImages = true;
   if ( !P.executeGlobal() || !P.integrationImageId )
      throw new Error( "The dark frames could not be integrated (see the console)." );
   const window = ImageWindow.windowById( P.integrationImageId );
   try
   {
      const image = window.mainView.image;
      if ( image.numberOfNominalChannels !== 1 )
         throw new Error( "The dark frames must be camera raw files or one-channel images." );
      const plane = new Float32Array( image.width * image.height );
      image.getSamples( plane, new Rect( 0, 0, image.width, image.height ), 0 );
      return { width: image.width, height: image.height, plane: plane };
   }
   finally
   {
      window.forceClose();
   }
}

/**
 * The master dark: one file is used as it is, several are integrated.
 * @returns {{width: number, height: number, plane: Float32Array, frames: number, integrated: boolean}}
 */
function clLoadMasterDark( darkFiles )
{
   if ( darkFiles.length === 1 )
   {
      const dark = clReadCfa( darkFiles[ 0 ] );
      console.writeln( "Master dark: " + darkFiles[ 0 ] );
      return { width: dark.width, height: dark.height, plane: dark.plane, frames: 1, integrated: false };
   }
   const dark = clIntegrateDarks( darkFiles );
   return { width: dark.width, height: dark.height, plane: dark.plane, frames: darkFiles.length, integrated: true };
}

/** Demosaics one CFA plane with the Debayer process (VNG); returns 3 new planes. */
function clDebayer( plane, width, height, pattern )
{
   const id = "CleanLighten_cfa";
   const cfaWindow = new ImageWindow( width, height, 1, 32, true/*float*/, false/*color*/, id );
   let rgbWindow = null;
   try
   {
      const view = cfaWindow.mainView;
      view.beginProcess( UndoFlag.NoSwapFile );
      view.image.setSamples( plane, new Rect( 0, 0, width, height ), 0 );
      view.endProcess();
      const P = new Debayer;
      P.cfaPattern = Debayer[ pattern ];
      P.debayerMethod = Debayer.VNG;
      P.evaluateNoise = false;
      P.evaluateSignal = false;
      P.noGUIMessages = true;
      P.showImages = true;
      if ( !P.executeOn( view ) || !P.outputImage )
         throw new Error( "Debayer failed (see the console)." );
      rgbWindow = ImageWindow.windowById( P.outputImage );
      const rgb = rgbWindow.mainView.image;
      return [ 0, 1, 2 ].map( c =>
      {
         const out = new Float32Array( width * height );
         rgb.getSamples( out, new Rect( 0, 0, width, height ), c );
         return out;
      } );
   }
   finally
   {
      if ( rgbWindow !== null )
         rgbWindow.forceClose();
      cfaWindow.forceClose();
   }
}

/**
 * Frame reader with dark subtraction. The pedestal is set from the first frame
 * read and then kept for all frames.
 */
class ClDarkReader
{
   constructor( masterDark )
   {
      this.dark = masterDark;
      this.pedestal = -1;
      this.pattern = null;
      this.cosmeticCounts = new Map();   // a frame may be read several times (hot pixel search, neighbours)
   }

   /** Photosites corrected by the cosmetic correction, over all frames read. */
   get cosmeticPixels()
   {
      let n = 0;
      this.cosmeticCounts.forEach( c => { n += c; } );
      return n;
   }

   read( filePath )
   {
      const raw = clReadCfa( filePath );
      if ( raw.width !== this.dark.width || raw.height !== this.dark.height )
         throw new Error( format( "The dark is %d x %d but the frame %s is %d x %d.",
                                  this.dark.width, this.dark.height, filePath, raw.width, raw.height ) );
      if ( this.pedestal < 0 )
      {
         this.pedestal = clAutoPedestal( raw.plane, this.dark.plane, raw.width, raw.height );
         this.pattern = raw.pattern;
         console.writeln( format( "Dark subtraction: pedestal %d DN (16-bit), %s", Math.round( this.pedestal * 65535 ),
                                  this.pattern ? "Bayer " + this.pattern + ", demosaiced with VNG" : "monochrome" ) );
      }
      else if ( raw.pattern !== this.pattern )
         throw new Error( "All frames must have the same Bayer pattern: " + filePath );
      const subtracted = clSubtractDark( raw.plane, this.dark.plane, this.pedestal );
      if ( !this.pattern )
         return { width: raw.width, height: raw.height, planes: [ subtracted ], keywords: raw.keywords };
      const cosmetic = clCosmeticCfa( subtracted, raw.width, raw.height );
      this.cosmeticCounts.set( filePath, cosmetic.corrected );
      const planes = clDebayer( cosmetic.plane, raw.width, raw.height, this.pattern );
      return { width: raw.width, height: raw.height, planes: planes, keywords: raw.keywords };
   }
}

function clMasterDarkPath( outputPath )
{
   return File.extractDrive( outputPath ) + File.extractDirectory( outputPath ) + "/" +
          File.extractName( outputPath ) + CL_MASTER_DARK_SUFFIX + ".xisf";
}
