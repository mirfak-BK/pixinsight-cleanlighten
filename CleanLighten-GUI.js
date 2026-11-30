// ----------------------------------------------------------------------------
// CleanLighten-GUI.js - dialog.
// ----------------------------------------------------------------------------

#include <pjsr/DataType.jsh>

const CL_IMAGE_EXTENSIONS = [ "*.xisf", "*.fit", "*.fits", "*.fts", "*.tif", "*.tiff", "*.jpg", "*.jpeg", "*.png",
                              "*.cr2", "*.cr3", "*.nef", "*.arw", "*.raf", "*.orf", "*.rw2", "*.dng", "*.pef" ];
const CL_LANGUAGE_SETTING = "CleanLighten/language";
const CL_LABEL_KEYS = [ "framesLabel", "darkLabel", "outputLabel", "sizeLabel", "sigmaLabel", "sharpLabel", "areaLabel", "driftLabel" ];
const CL_SIZE_KEYS = [ "size1", "size3", "size5" ];

/** Restores the language chosen last time (English when none). */
function clLoadLanguageSetting()
{
   const value = Settings.read( CL_LANGUAGE_SETTING, DataType_UCString );
   if ( Settings.lastReadOK )
      clSetLanguage( value );
}

function clLabel( parent, text, width )
{
   const label = new Label( parent );
   label.text = text;
   if ( width )
      label.minWidth = width;
   label.textAlignment = TextAlignment.Right | TextAlignment.VertCenter;
   return label;
}

function clRow( parent, labelText, labelWidth, controls, toolTip )
{
   const sizer = new HorizontalSizer;
   sizer.spacing = 4;
   sizer.add( clLabel( parent, labelText, labelWidth ) );
   controls.forEach( c => { c.toolTip = toolTip; sizer.add( c ); } );
   sizer.addStretch();
   return sizer;
}

/** A plain Edit for a number: pjsr/NumericControl.jsh does not load under the V8 engine. */
function clNumberEdit( parent, value, sample )
{
   const edit = new Edit( parent );
   edit.text = String( value );
   edit.setFixedWidth( parent.font.width( sample ) );
   return edit;
}

function clSpin( parent, value, min, max )
{
   const spin = new SpinBox( parent );
   spin.minValue = min;
   spin.maxValue = max;
   spin.value = value;
   return spin;
}

function clPushButton( parent, text, onClick )
{
   const button = new PushButton( parent );
   button.text = text;
   button.onClick = onClick;
   return button;
}

function clParseNumber( edit, name )
{
   const value = parseFloat( edit.text );
   if ( !isFinite( value ) )
      throw new Error( name + ": not a number: " + edit.text );
   return value;
}

function clAddNode( treeBox, path )
{
   const node = new TreeBoxNode( treeBox );
   node.setText( 0, path );
}

function clListed( treeBox )
{
   const files = [];
   for ( let i = 0; i < treeBox.numberOfChildren; ++i )
      files.push( treeBox.child( i ).text( 0 ) );
   return files;
}

/** Lets the user pick image files and appends the ones not listed yet (macOS "._" files are skipped). */
function clAddFilesTo( treeBox )
{
   const d = new OpenFileDialog;
   d.multipleSelections = true;
   d.filters = [ [ clMsg( "imageFiles" ) ].concat( CL_IMAGE_EXTENSIONS ), [ clMsg( "allFiles" ), "*" ] ];
   if ( !d.execute() )
      return;
   const existing = clListed( treeBox );
   d.filePaths.filter( f => existing.indexOf( f ) < 0 && !File.extractName( f ).startsWith( "._" ) )
              .forEach( f => clAddNode( treeBox, f ) );
}

class ClDialog extends Dialog
{
   constructor( params )
   {
      super();
      this.params = params;
      this.relaunch = false;
      this.windowTitle = CL_TITLE;
      const lw = Math.max.apply( null, CL_LABEL_KEYS.map( key => this.font.width( clMsg( key ) + "MM" ) ) );

      const info = new Label( this );
      info.useRichText = true;
      info.wordWrapping = true;
      info.minWidth = 620;
      info.text = format( clMsg( "info" ), CL_TITLE, CL_VERSION );

      this.fileList = new TreeBox( this );
      this.fileList.multipleSelection = true;
      this.fileList.rootDecoration = false;
      this.fileList.alternateRowColor = true;
      this.fileList.headerVisible = false;
      this.fileList.numberOfColumns = 1;
      this.fileList.setMinSize( 560, 180 );
      this.fileList.toolTip = clMsg( "framesTip" );
      params.files.forEach( f => this.addFileNode( f ) );
      const fileButtons = new VerticalSizer;
      fileButtons.spacing = 4;
      fileButtons.add( clPushButton( this, clMsg( "addFiles" ), () => this.addFiles() ) );
      fileButtons.add( clPushButton( this, clMsg( "removeFiles" ), () => this.removeSelected() ) );
      fileButtons.add( clPushButton( this, clMsg( "clearFiles" ), () => this.fileList.clear() ) );
      fileButtons.add( clPushButton( this, clMsg( "sortFiles" ), () => this.sortFiles() ) );
      fileButtons.addStretch();
      const filesSizer = new HorizontalSizer;
      filesSizer.spacing = 4;
      const framesLabel = clLabel( this, clMsg( "framesLabel" ), lw );
      framesLabel.textAlignment = TextAlignment.Right | TextAlignment.Top;
      filesSizer.add( framesLabel );
      filesSizer.add( this.fileList, 100 );
      filesSizer.add( fileButtons );

      this.darkList = new TreeBox( this );
      this.darkList.multipleSelection = true;
      this.darkList.rootDecoration = false;
      this.darkList.alternateRowColor = true;
      this.darkList.headerVisible = false;
      this.darkList.numberOfColumns = 1;
      this.darkList.setMinSize( 560, 70 );
      this.darkList.toolTip = clMsg( "darkTip" );
      params.darkFiles.forEach( f => clAddNode( this.darkList, f ) );
      const darkButtons = new VerticalSizer;
      darkButtons.spacing = 4;
      darkButtons.add( clPushButton( this, clMsg( "addDarks" ), () => this.addDarks() ) );
      darkButtons.add( clPushButton( this, clMsg( "clearDarks" ), () => this.darkList.clear() ) );
      darkButtons.addStretch();
      const darkSizer = new HorizontalSizer;
      darkSizer.spacing = 4;
      const darkLabel = clLabel( this, clMsg( "darkLabel" ), lw );
      darkLabel.textAlignment = TextAlignment.Right | TextAlignment.Top;
      darkSizer.add( darkLabel );
      darkSizer.add( this.darkList, 100 );
      darkSizer.add( darkButtons );
      this.saveDarkCheck = new CheckBox( this );
      this.saveDarkCheck.text = clMsg( "saveDarkCheck" );
      this.saveDarkCheck.checked = params.saveMasterDark;
      this.saveDarkCheck.toolTip = clMsg( "saveDarkTip" );
      const saveDarkRow = new HorizontalSizer;
      saveDarkRow.addSpacing( lw + 4 );
      saveDarkRow.add( this.saveDarkCheck );
      saveDarkRow.addStretch();

      this.outputEdit = new Edit( this );
      this.outputEdit.text = params.outputPath;
      this.outputEdit.minWidth = 400;
      const outputButton = new ToolButton( this );
      outputButton.icon = this.scaledResource( ":/icons/select-file.png" );
      outputButton.setScaledFixedSize( 22, 22 );
      outputButton.onClick = () =>
      {
         const d = new SaveFileDialog;
         d.filters = [ [ "XISF", "*.xisf" ], [ "TIFF (16 bit)", "*.tif", "*.tiff" ], [ "FITS", "*.fits", "*.fit" ] ];
         const files = this.listedFiles();
         d.initialPath = this.outputEdit.text.trim() || ( files.length > 0 ? clDefaultOutputPath( files[ 0 ] ) : "" );
         if ( d.execute() )
            this.outputEdit.text = d.filePath;
      };
      const outputSizer = new HorizontalSizer;
      outputSizer.spacing = 4;
      outputSizer.add( clLabel( this, clMsg( "outputLabel" ), lw ) );
      outputSizer.add( this.outputEdit, 100 );
      outputSizer.add( outputButton );
      this.outputEdit.toolTip = outputButton.toolTip = clMsg( "outputTip" );

      this.sizeCombo = new ComboBox( this );
      CL_SIZE_KEYS.forEach( key => this.sizeCombo.addItem( clMsg( key ) ) );
      this.sizeCombo.currentItem = Math.max( 0, CL_DEFECT_SIZES.indexOf( params.defectSize ) );
      this.sigmaEdit = clNumberEdit( this, params.kSigma, "000.00M" );
      this.sharpEdit = clNumberEdit( this, params.sharpness, "000.00M" );
      this.areaSpin = clSpin( this, params.maxArea, 0, 1000 );
      this.driftSpin = clSpin( this, params.drift, 0, 50 );

      this.hotCheck = new CheckBox( this );
      this.hotCheck.text = clMsg( "hotCheck" );
      this.hotCheck.checked = params.hotPixels;
      this.hotEdit = clNumberEdit( this, params.hotFraction, "0.000M" );
      this.hotCheck.onCheck = checked => { this.hotEdit.enabled = checked; };
      this.hotEdit.enabled = params.hotPixels;
      const hotRow = new HorizontalSizer;
      hotRow.spacing = 4;
      hotRow.addSpacing( lw + 4 );
      hotRow.add( this.hotCheck );
      hotRow.add( this.hotEdit );
      hotRow.addStretch();
      this.hotCheck.toolTip = this.hotEdit.toolTip = clMsg( "hotTip" );

      this.mapCheck = new CheckBox( this );
      this.mapCheck.text = clMsg( "mapCheck" );
      this.mapCheck.checked = params.saveMap;
      this.mapCheck.toolTip = clMsg( "mapTip" );
      this.secondCheck = new CheckBox( this );
      this.secondCheck.text = clMsg( "secondCheck" );
      this.secondCheck.checked = params.saveSecond;
      this.secondCheck.toolTip = clMsg( "secondTip" );
      this.openCheck = new CheckBox( this );
      this.openCheck.text = clMsg( "openResult" );
      this.openCheck.checked = params.openResult;
      const checks = new VerticalSizer;
      checks.spacing = 4;
      checks.add( this.secondCheck );
      checks.add( this.mapCheck );
      checks.add( this.openCheck );
      const checkRow = new HorizontalSizer;
      checkRow.addSpacing( lw + 4 );
      checkRow.add( checks );
      checkRow.addStretch();

      this.resultLabel = new Label( this );
      this.resultLabel.useRichText = true;
      this.resultLabel.wordWrapping = true;
      this.resultLabel.minHeight = 110;
      this.resultLabel.styleSheet = "QLabel { padding: 6px; }";
      this.resultLabel.frameStyle = FrameStyle.Box;

      const languageLabel = clLabel( this, clMsg( "language" ) );
      this.languageCombo = new ComboBox( this );
      CL_LANGUAGES.forEach( l => this.languageCombo.addItem( CL_LANGUAGE_NAMES[ l ] ) );
      this.languageCombo.currentItem = CL_LANGUAGES.indexOf( clLanguage() );
      this.languageCombo.onItemSelected = index =>
      {
         if ( CL_LANGUAGES[ index ] === clLanguage() )
            return;
         clSetLanguage( CL_LANGUAGES[ index ] );
         Settings.write( CL_LANGUAGE_SETTING, DataType_UCString, clLanguage() );
         this.collectQuietly();
         this.relaunch = true;
         this.cancel();
      };
      const run = clPushButton( this, clMsg( "run" ), () => this.run_() );
      run.defaultButton = true;
      const buttons = new HorizontalSizer;
      buttons.spacing = 6;
      buttons.add( languageLabel );
      buttons.add( this.languageCombo );
      buttons.addStretch();
      buttons.add( run );
      buttons.add( clPushButton( this, clMsg( "close" ), () => this.cancel() ) );

      this.sizer = new VerticalSizer;
      this.sizer.margin = 8;
      this.sizer.spacing = 6;
      this.sizer.add( info );
      this.sizer.add( filesSizer, 100 );
      this.sizer.add( darkSizer );
      this.sizer.add( saveDarkRow );
      this.sizer.add( outputSizer );
      this.sizer.add( clRow( this, clMsg( "sizeLabel" ), lw, [ this.sizeCombo ], clMsg( "sizeTip" ) ) );
      this.sizer.add( clRow( this, clMsg( "sigmaLabel" ), lw, [ this.sigmaEdit ], clMsg( "sigmaTip" ) ) );
      this.sizer.add( clRow( this, clMsg( "sharpLabel" ), lw, [ this.sharpEdit ], clMsg( "sharpTip" ) ) );
      this.sizer.add( clRow( this, clMsg( "areaLabel" ), lw, [ this.areaSpin ], clMsg( "areaTip" ) ) );
      this.sizer.add( clRow( this, clMsg( "driftLabel" ), lw, [ this.driftSpin ], clMsg( "driftTip" ) ) );
      this.sizer.add( hotRow );
      this.sizer.add( checkRow );
      this.sizer.add( this.resultLabel );
      this.sizer.add( buttons );
      this.adjustToContents();
   }

   addFileNode( path )
   {
      clAddNode( this.fileList, path );
   }

   listedFiles()
   {
      return clListed( this.fileList );
   }

   addFiles()
   {
      clAddFilesTo( this.fileList );
   }

   addDarks()
   {
      clAddFilesTo( this.darkList );
   }

   removeSelected()
   {
      for ( let i = this.fileList.numberOfChildren - 1; i >= 0; --i )
         if ( this.fileList.child( i ).selected )
            this.fileList.remove( i );
   }

   sortFiles()
   {
      const files = this.listedFiles().sort();
      this.fileList.clear();
      files.forEach( f => this.addFileNode( f ) );
   }

   /** Copies the controls into the parameters; throws on an invalid number. */
   collect()
   {
      const p = this.params;
      p.files = this.listedFiles();
      p.darkFiles = clListed( this.darkList );
      p.saveMasterDark = this.saveDarkCheck.checked;
      p.outputPath = this.outputEdit.text.trim();
      p.defectSize = CL_DEFECT_SIZES[ this.sizeCombo.currentItem ];
      p.kSigma = clParseNumber( this.sigmaEdit, clMsg( "sigmaLabel" ) );
      p.sharpness = clParseNumber( this.sharpEdit, clMsg( "sharpLabel" ) );
      p.maxArea = this.areaSpin.value;
      p.drift = this.driftSpin.value;
      p.hotPixels = this.hotCheck.checked;
      p.hotFraction = clParseNumber( this.hotEdit, clMsg( "hotCheck" ) );
      p.saveSecond = this.secondCheck.checked;
      p.saveMap = this.mapCheck.checked;
      p.openResult = this.openCheck.checked;
   }

   /** Keeps what can be kept across a language change, ignoring invalid numbers. */
   collectQuietly()
   {
      try
      {
         this.collect();
      }
      catch ( x )
      {
         this.params.files = this.listedFiles();
         this.params.darkFiles = clListed( this.darkList );
      }
   }

   run_()
   {
      try
      {
         this.collect();
         if ( this.params.files.length === 0 )
         {
            this.resultLabel.text = "<p>" + clMsg( "noFile" ) + "</p>";
            return;
         }
         const summary = clRun( this.params );
         this.resultLabel.text = clReportHtml( summary );
         if ( this.params.openResult )
            [ summary.output, summary.map ].filter( f => f ).forEach( f =>
            {
               const windows = ImageWindow.open( f );
               if ( windows.length > 0 )
                  windows[ 0 ].show();
            } );
      }
      catch ( x )
      {
         this.resultLabel.text = "<p><b>Error:</b> " + x.message + "</p>";
         console.criticalln( x.toString() );
      }
   }
}
