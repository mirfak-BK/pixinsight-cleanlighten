// ----------------------------------------------------------------------------
// CleanLighten-Strings.js - dialog and result texts in English and Japanese.
//
// Messages may contain format() specifiers (%s, %d, %.1f); both languages
// must use the same specifiers in the same order (checked by the tests).
// Console log messages stay in English.
// ----------------------------------------------------------------------------

const CL_LANGUAGES = [ "en", "ja" ];
const CL_LANGUAGE_NAMES = { en: "English", ja: "日本語" };

const CL_STRINGS = {
   en: {
      language: "Language:",
      imageFiles: "Image files",
      allFiles: "All files",
      info: "<p><b>%s %s</b> &mdash; lighten (maximum) composite without cosmic rays and hot pixels. " +
            "Firefly trails, meteors and star trails are kept: a cosmic ray is sharp, only a few pixels large and " +
            "not in the previous or next frame; a firefly trail is long or soft; a star is still nearby in the next frame; " +
            "a hot pixel is at the same position in most frames. Frames must be taken from a fixed camera position.</p>",
      framesLabel: "Frames:",
      framesTip: "<p>The frames to combine, in shooting order (the previous and next frame are used to recognize stars). " +
                 "Any format PixInsight reads: camera raw, JPEG, TIFF, XISF, FITS.</p>",
      addFiles: "Add files",
      removeFiles: "Remove",
      clearFiles: "Clear",
      sortFiles: "Sort by name",
      outputLabel: "Output file:",
      outputTip: "<p>When empty, &lt;first frame&gt;_lighten.xisf is written next to the first frame. " +
                 ".xisf and .fits are written as 32-bit floating point, .tif as 16-bit.</p>",
      darkLabel: "Dark frames (optional):",
      darkTip: "<p>Dark frames taken with the same camera, exposure, ISO and temperature as the frames, or one master dark " +
               "(for example WBPP's masterDark .xisf). Several darks are integrated like WBPP does (average, winsorized " +
               "sigma clipping). The frames are then read as raw sensor data, the dark is subtracted and they are " +
               "demosaiced (VNG): warm pixels that are too faint to be detected one frame at a time disappear. " +
               "The frames must be camera raw files (or one-channel CFA / monochrome images). The colours stay those " +
               "of the sensor (no white balance), as with WBPP.</p>",
      addDarks: "Add darks",
      clearDarks: "Clear",
      saveDarkCheck: "Save the master dark integrated from several darks (_masterDark.xisf)",
      saveDarkTip: "<p>Writes the master dark next to the output, to be reused as a single dark next time.</p>",
      sizeLabel: "Defect size:",
      size1: "1 pixel (raw CFA, monochrome camera)",
      size3: "Up to 3 pixels (demosaiced raw, JPEG, TIFF)",
      size5: "Up to 5 pixels (soft or upscaled images)",
      sizeTip: "<p>How large a single cosmic ray or hot pixel looks in the frames. Demosaicing and JPEG compression " +
               "spread a one-pixel defect over about 3 x 3 pixels.</p>",
      sigmaLabel: "Detection threshold (sigma):",
      sigmaTip: "<p>How much brighter than its surroundings a pixel must be, in units of the image noise. " +
                "Lower finds fainter cosmic rays but risks touching faint stars.</p>",
      sharpLabel: "Sharpness:",
      sharpTip: "<p>A defect must be this many times brighter than its ring of neighbours. Stars and fireflies are soft " +
                "(their neighbours are bright too); cosmic rays and hot pixels are not. Raise it if faint small objects are lost.</p>",
      areaLabel: "Max defect area (pixels, 0 = auto):",
      areaTip: "<p>Larger objects are never removed. Firefly trails and meteors are larger than this; " +
               "lower it if short firefly blinks are lost, raise it if long cosmic-ray streaks remain. " +
               "Automatic: 8, 20 or 40 pixels for the three defect sizes.</p>",
      driftLabel: "Star drift between frames (pixels):",
      driftTip: "<p>An object found within this distance in the previous or next frame is kept (stars drift slowly). " +
                "Use the largest star movement from one frame to the next.</p>",
      hotCheck: "Detect hot pixels; fraction of frames:",
      hotTip: "<p>A sharp small defect at the same position in at least this fraction of the frames is a hot pixel " +
              "and is replaced in the composite by its surroundings.</p>",
      mapCheck: "Also save a map of the rejected pixels (_rejected.xisf)",
      mapTip: "<p>For checking: shows in what fraction of the frames each pixel was rejected. " +
              "Firefly trails must not appear in it.</p>",
      secondCheck: "Also save the composite without the brightest value (_second)",
      secondTip: "<p>Every pixel gets its second-brightest value instead of the maximum, so a light point that is in " +
                 "one frame only is not in it. Use it as a layer in an image editor to paint over a light point that " +
                 "should not be in the composite. Saved next to the result, in the same format.</p>",
      openResult: "Open the result in PixInsight",
      run: "Combine",
      close: "Close",
      noFile: "Add the frames first.",
      resultHeader: "<p><b>%d frames</b>, %d x %d, %d channel(s), %.1f s</p>",
      resultCosmic: "<p>Cosmic rays removed: %d. Kept as real objects: %d large (trails), %d also in a neighbouring frame (stars).</p>",
      resultHot: "<p>Hot pixels: %d (from %d sampled frames).</p>",
      resultHotOff: "<p>Hot pixel detection: off.</p>",
      resultHotDark: "<p>Hot pixels: removed by the dark and the cosmetic correction (no separate search).</p>",
      resultDark: "<p>Dark subtracted: %d dark frame(s), pedestal %d DN. Hot pixels left over by the dark: %d photosite(s) corrected.</p>",
      writtenMasterDark: "<p>Master dark: %s</p>",
      written: "<p>Written: %s</p>",
      writtenMap: "<p>Rejection map: %s</p>",
      writtenSecond: "<p>Composite without the brightest value: %s</p>"
   },
   ja: {
      language: "言語:",
      imageFiles: "画像ファイル",
      allFiles: "すべてのファイル",
      info: "<p><b>%s %s</b> &mdash; 宇宙線とホットピクセルを除いて比較明合成します。" +
            "ホタルの光跡、流星、星の軌跡は残します。宇宙線は鋭く、数画素の大きさで、前後のフレームにはありません。" +
            "ホタルの光跡は長いか、ぼけています。星は次のフレームでも近くにあります。" +
            "ホットピクセルはほとんどのフレームで同じ位置にあります。カメラを固定して撮ったフレームが対象です。</p>",
      framesLabel: "フレーム:",
      framesTip: "<p>合成するフレーム（撮影順。星を見分けるのに前後のフレームを使います）。" +
                 "PixInsightが読める形式なら何でも使えます：RAW、JPEG、TIFF、XISF、FITS。</p>",
      addFiles: "ファイルを追加",
      removeFiles: "削除",
      clearFiles: "すべて削除",
      sortFiles: "名前順に並べる",
      outputLabel: "出力ファイル:",
      outputTip: "<p>空欄のときは、最初のフレームと同じフォルダに &lt;最初のフレーム&gt;_lighten.xisf を書き出します。" +
                 ".xisf と .fits は32ビット浮動小数点、.tif は16ビットで書き出します。</p>",
      darkLabel: "ダーク（任意）:",
      darkTip: "<p>フレームと同じカメラ・露出時間・ISO・温度で撮ったダークフレーム、またはマスターダーク1枚" +
               "（WBPPの masterDark .xisf など）。複数のダークはWBPPと同じ方法（平均、Winsorized シグマクリップ）で合成します。" +
               "フレームはセンサーの生データとして読み込み、ダークを引いてからディベイヤー（VNG）します。" +
               "1枚ずつでは検出できない弱いホットピクセル（温かいピクセル）が消えます。" +
               "フレームはカメラのRAW（または1チャンネルのCFA・モノクロ画像）である必要があります。" +
               "色はWBPPと同じくセンサーの色のまま（ホワイトバランスなし）です。</p>",
      addDarks: "ダークを追加",
      clearDarks: "すべて削除",
      saveDarkCheck: "複数のダークから作ったマスターダークを保存する（_masterDark.xisf）",
      saveDarkTip: "<p>マスターダークを出力ファイルと同じフォルダに書き出します。次からはこれを1枚のダークとして使えます。</p>",
      sizeLabel: "欠陥の大きさ:",
      size1: "1画素（ベイヤーのままのRAW、モノクロカメラ）",
      size3: "3画素まで（現像したRAW、JPEG、TIFF）",
      size5: "5画素まで（ぼけた画像、拡大した画像）",
      sizeTip: "<p>宇宙線やホットピクセル1個がフレーム上でどのくらいの大きさに見えるか。" +
               "ディベイヤー（現像）やJPEG圧縮で、1画素の欠陥は約3×3画素に広がります。</p>",
      sigmaLabel: "検出しきい値（シグマ）:",
      sigmaTip: "<p>周囲よりどれだけ明るい画素を対象にするか（画像のノイズの何倍か）。" +
                "下げるとより暗い宇宙線も見つかりますが、暗い星に触れるおそれがあります。</p>",
      sharpLabel: "鋭さ:",
      sharpTip: "<p>欠陥は、すぐ周りの画素よりこの倍数以上明るくなければなりません。星やホタルはぼけている（周りも明るい）ので" +
                "当てはまりません。宇宙線とホットピクセルは当てはまります。暗く小さいものが消えるときは上げてください。</p>",
      areaLabel: "欠陥の最大面積（画素、0 = 自動）:",
      areaTip: "<p>これより大きいものは決して消しません。ホタルの光跡や流星はこれより大きくなります。" +
               "短いホタルの点滅が消えるときは下げ、長い宇宙線の筋が残るときは上げてください。" +
               "自動では、欠陥の大きさに応じて8、20、40画素です。</p>",
      driftLabel: "フレーム間の星の移動量（画素）:",
      driftTip: "<p>前後のフレームでこの距離以内に同じような明るさのものがあれば残します（星はゆっくり動くため）。" +
                "1フレームあたりの星の移動量の最大値にしてください。</p>",
      hotCheck: "ホットピクセルを検出する。フレームの割合:",
      hotTip: "<p>この割合以上のフレームで同じ位置にある鋭く小さい欠陥をホットピクセルとし、" +
              "合成結果ではその周囲の値で置き換えます。</p>",
      mapCheck: "除外した画素のマップも保存する（_rejected.xisf）",
      mapTip: "<p>確認用：各画素が何割のフレームで除外されたかを示します。" +
              "ここにホタルの光跡が写っていなければ正しく動いています。</p>",
      secondCheck: "最大値を除いた合成も保存する（_second）",
      secondTip: "<p>各画素の最大値の代わりに2番目に明るい値を使った合成です。1フレームにしかない光点は入りません。" +
                 "画像編集ソフトのレイヤーとして使い、合成結果に残った不要な光点を部分的に置き換えるのに使います。" +
                 "結果と同じ場所に同じ形式で保存します。</p>",
      openResult: "結果をPixInsightで開く",
      run: "合成",
      close: "閉じる",
      noFile: "先にフレームを追加してください。",
      resultHeader: "<p><b>%dフレーム</b>、%d x %d、%dチャンネル、%.1f秒</p>",
      resultCosmic: "<p>除去した宇宙線：%d個。本物として残したもの：大きいもの（光跡）%d個、前後のフレームにもあるもの（星）%d個。</p>",
      resultHot: "<p>ホットピクセル：%d個（%dフレームから検出）。</p>",
      resultHotOff: "<p>ホットピクセル検出：オフ。</p>",
      resultHotDark: "<p>ホットピクセル：ダークとコスメティック補正で除去（個別の検出はしません）。</p>",
      resultDark: "<p>ダークを引きました：ダーク%d枚、ペデスタル %d DN。ダークで取り切れなかったホットピクセル：%d画素を補正。</p>",
      writtenMasterDark: "<p>マスターダーク：%s</p>",
      written: "<p>書き出しました：%s</p>",
      writtenMap: "<p>除外マップ：%s</p>",
      writtenSecond: "<p>最大値を除いた合成：%s</p>"
   }
};

// the dialog language (user interface state)
const clLanguageState = { current: "en" };

function clLanguage()
{
   return clLanguageState.current;
}

/** Selects the language; returns false (and keeps the current one) for an unknown language. */
function clSetLanguage( language )
{
   if ( CL_LANGUAGES.indexOf( language ) < 0 )
      return false;
   clLanguageState.current = language;
   return true;
}

/** Text for `key` in the current language, else in English, else the key itself. */
function clMsg( key )
{
   const table = CL_STRINGS[ clLanguageState.current ];
   if ( table && table[ key ] !== undefined )
      return table[ key ];
   return ( CL_STRINGS.en[ key ] !== undefined ) ? CL_STRINGS.en[ key ] : key;
}

if ( typeof module !== "undefined" && module.exports )
   module.exports = { CL_LANGUAGES, CL_LANGUAGE_NAMES, CL_STRINGS, clLanguage, clSetLanguage, clMsg };
