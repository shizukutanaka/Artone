# Artone v3 機能地図 (FEATURE-MAP)

作成日: 2026-12-12。対象は `origin/main` 相当のコミット `b0ccb82` 系ワークツリー。この地図は製品計画ではなく現行コードを写す。README/CLAUDE.md の目標と実装がずれている箇所は、現行コードで確認できた側を優先し、未配線・未実装を明記する。

凡例:

- **UI**: 現在の React アプリ (`app/entry.tsx` → `AppRoot` → `EditorUI`) から到達できる。
- **エンジンAPI**: `ArtoneApp` がインスタンス化しているが、製品 UI からの操作経路が無い/限られる。
- **実装のみ**: モジュールとテストはあるが、`ArtoneApp` または製品 UI に配線されていない。
- **未実装/凍結**: repo 内ドキュメント自身が未実装または凍結と明記している。

## 1. 機能一覧

### 1.1 UI に到達する機能

| 機能 | UI での到達方法 | 識別子 | 備考 |
|---|---|---|---|
| 初回セットアップ | 初回起動時に全画面表示。経験レベル → テンプレート → メディア投入の3ステップ | `FirstRunExperience`, `TEMPLATE_CONFIGS`, `artone-first-run-done`, `artone-level` | 完了後は localStorage に記録。レベルは `beginner`/`intermediate`/`pro`、内部 tier は `essential`/`standard`/`pro` |
| メディア取り込み | 初回画面のドロップ面、エディタ左の Import ボタン、エディタ本体へのドラッグ&ドロップ、Cmd/Ctrl+I、コマンドパレット | `IMPORT_FILE_ACCEPT`, `acceptsFile`, `import-button`, `file-input`, `DropZone` | 受付指定は `video/*,audio/*,image/*,.srt,.vtt`。実際のメディア分類は拡張子 whitelist |
| メディアブラウザ | 左サイドバー。隠れている場合はプレビュー左上の `▷` で再表示 | `MediaBrowser`, `media-browser`, `media-item` | 選択・削除・検索。サムネイル/解像度/尺は engine 側 `mergeEngineMetadata` で反映 |
| プレビュー | 中央上段。メディアまたはタイムラインクリップ選択で表示 | `PreviewPane`, `preview`, `preview-video`, `SEEK_SYNC_THRESHOLD_SEC` | `<video>`/`<img>`/音声アイコンを使う DOM プレビュー。WebGPU 合成プレビューではない |
| タイムライン表示/直接操作 | 中央下段。ルーラークリックでシーク、クリップをドラッグ/端ドラッグ | `TimelineView`, `timeline`, `timeline-clip`, `timeline-ruler`, `playhead`, `computeClipDrag` | 移動とリサイズは Command 経由で履歴に入る。Ctrl/Cmd+wheel でズーム |
| 再生/シーク | 上部中央の ▶/⏸、Space、J/K/L、左右矢印、Home/End | `buildKeydownHandler`, `togglePlayback`, `jklControl`, `stepFrame` | J/K/L・フレームステップは `ShortcutManager` 経由。Space 等は shell 側ハンドラでも処理 |
| クリップ構造編集 | クリップ選択後に B (split)、Delete、Shift+Delete、`;` (lift)、`'` (extract)。ドラッグで移動/トリム | `splitAtPlayhead`, `deleteSelectedCommand`, `liftCommand`, `extractCommand`, `moveClipCommand`, `resizeClipCommand` | `copy`/`paste` は既定ショートカット表にあるが callback 登録が無く実効しない |
| Inspector | F7 で右パネル開閉。クリップ選択中に表示 | `Inspector`, `toClipSelection`, `clipEditKind`, `setClipTransformCommand`, `moveResizeClipCommand` | 実効するのは clip の開始/尺と transform/opacity。名前入力はあるが `clipEditKind` に名前比較が無くエンジンへ書き戻されない。effect/audio/project selection を作る UI 経路は無い |
| Undo/Redo/Save | Cmd/Ctrl+Z、Cmd/Ctrl+Shift+Z、Cmd/Ctrl+S。コマンドパレットからも実行 | `HistoryManager`, `ProjectManager`, `saveProject`, `updateCaptions` | 履歴は `maxCommands` まで。保存は IndexedDB 永続化。履歴本体の永続化制約は §3 |
| プロジェクト Open/New/Save As | ショートカットは Ctrl/Cmd+O/N、Ctrl/Cmd+Shift+S | `openProject`, `newProject`, `saveAs` | engine が emit するが `dispatchAppCommand` に対応 case が無く、現状は実効しない。Open/New/Save As の画面も無い |
| コマンドパレット | Cmd/Ctrl+K または右上 `⌘K` | `CommandPalette`, `createDefaultCommands`, `searchItems`, `cmd-cut` | 表示は tier フィルタ済み最大12件。`cmd-cut`/`cmd-copy`/`cmd-paste`/`cmd-multicam`/`cmd-otio` と `set-theme`/`set-shortcuts`/`help-about` は現状 no-op に落ちる |
| エクスポート | Ctrl/Cmd+Shift+E で Export パネル、プリセットボタンを押す。パレットの Export は既定プリセットを直接実行 | `ExportPanel`, `EXPORT_PRESETS`, `exportProject`, `exportMediaFile`, `renderTimeline`, `containerForPreset` | 実出力は mp4/webm。単一クリップはパケット複写、連結/空白/変形ありは Canvas 再レンダリング。gif プリセットは現行経路では unsupported error |
| 字幕取り込み/確認 | メディア取り込みと同じ picker/drop から `.srt`/`.vtt` を入れる。成功時に字幕パネルが開く | `captionFormatFromFileName`, `importCaption`, `CaptionPanel`, `caption-panel`, `caption-item` | パネルは read-only 一覧。`CaptionManager` は ASS も扱えるが、製品 import path が受けるのは `.srt`/`.vtt` のみ |
| スコープパネル | pro tier のコマンドパレットで Video Scopes | `ScopesPanel`, `renderScopePlaceholder`, `ScopesManager` | パネルとトグルはあるが canvas は静的プレースホルダ。実映像解析は UI に接続されていない |
| 自動保存/クラッシュ復旧 | 自動。再起動時に snapshot があれば browser `confirm` で復旧確認 | `RecoveryManager`, `saveSnapshot`, `restoreSnapshot`, `showRecoveryDialog`, `artone_crash_flag` | 復旧確認はネイティブ confirm。復旧失敗/自動保存失敗はエラートースト側に流れる |
| エラー表示/境界 | 初期化失敗は全画面、実行時失敗は右下トースト、React 例外は境界画面 | `ErrorBoundary`, `init:partial`, `recoveryError`, `clearError` | import/export の例外は `error` state に入る |
| 国際化 | 起動時にブラウザ言語から自動選択 | `setupI18n`, `TIER1_LOCALES`, `t` | 実翻訳 JSON は `i18n/` に11件 (ar/de/en/es/fr/ja/ko/pt/ru/zh-Hans/zh-Hant)。UI に手動言語切替は無い |
| PWA/オフライン cache | production build 起動時に自動登録 | `ServiceWorkerManager`, `shouldRegisterServiceWorker`, `public/sw.js` | dev では登録しない。Electron `app://` では登録失敗を記録するだけ |
| 段階的機能開示 | 初回レベル選択で決まる | `FeatureTier`, `featureTier`, `tierFromLevel`, `activeTier` | 課金ゲートではない。`essential` では右パネル全体が表示されないため、caption/color 等を開いても見えない |

### 1.2 エンジンAPI・実装のみ・未配線の機能

| 機能/範囲 | 入口 | 識別子 | 状態と備考 |
|---|---|---|---|
| マグネティックタイムライン本体 | `ArtoneApp.timeline` | `MagneticTimeline`, `serializeTimelineState`, `deserializeTimelineState` | UI 配線済みの中核。スナップ、in/out、選択、JKL、Command 生成を持つ |
| 高度トリム/範囲編集 | module import / tests | `rippleTrimStart`, `rollTrim`, `slipClip`, `slideClip`, `liftRange`, `extractRange` | 実装とテストはある。tool 系ショートカットには callback が無く、UI からは直接到達しない |
| マーカー/チャプター | `ArtoneApp.markers` | `MarkerManager`, `addMarker`, `nextMarker`, `prevMarker` | インスタンスはあり recovery にも入るが、`addMarker` 等の emit は `dispatchAppCommand` で未処理。UI なし |
| マルチカム | `ArtoneApp.multiCam` | `MultiCamEditor`, `switchCamera`, `cmd-multicam` | エンジンAPIのみ。パレット項目は no-op、1-9キーの `switchCamera` emit も UI 側未処理 |
| ネストシーケンス | module import / tests | `NestedSequenceManager` | 実装のみ。`ArtoneApp` にも無い |
| テキストベース編集 | `ArtoneApp.textEditor` | `TextBasedEditor`, `cmd-text` | インスタンスはあるが text パネルは `PlaceholderPanel` |
| ショートカット customization/preset | `ArtoneApp.shortcuts` / module API | `ShortcutManager`, `applyPreset`, `updateShortcut`, `exportShortcuts` | Premiere/FCP/DaVinci preset と競合検出のAPIはあるが、設定 UI は無い。`set-shortcuts` palette item は空関数 |
| Fullscreen | Fキー (設計上) | `fullscreen`, `toggleFullscreen` | callback と dispatcher はあるが、shortcut context は `preview`、起動時 active context は `timeline` で切替 UI が無いため通常操作では発火しない |
| タイムリマップ/速度 | module import / tests | `outputToSource`, `speedAt`, `validateKeyframes` | 実装のみ。Inspector には速度欄を置かない旨コメントあり |
| シーン検出/自動リフレーム | module import / tests | `createSceneDetector`, `detectSceneCuts`, `computeReframe` | 実装のみ。製品 UI なし |
| GPU レンダリング/フレームキャッシュ | `ArtoneApp.render` | `RenderBackend`, `WebGPURenderEngine`, `WebGLFallbackRenderer`, `FrameCache` | `ArtoneApp` は生成するが、製品コードで `RenderBackend.initialize` / `renderLayers` を呼ぶ経路が無い。実プレビューは DOM media element |
| モーション推定/スタビライズ/リサンプル | module import / tests | `estimateGlobalMotion`, `stabilize`, `resample`, `resampleLanczos3` | 実装のみ。UI/エクスポート配線なし |
| カラーグレーディング | `ArtoneApp.colorGrading` | `ColorGradingEngine`, `LUTManager`, `parseCubeLUT`, `chromaKey` | エンジンはあるが color パネルは `PlaceholderPanel`。実映像への適用経路は未配線 |
| オーディオエンジン/DSP | `ArtoneApp.audio` / module import | `AudioEngine`, `LOUDNESS_TARGETS`, `createVAD`, `autoDuck`, `detectBeats`, `separateHPSS` | `audio.init()` は呼ばれるが、main/シェルからミックス処理やプレビューへの適用は確認できない。audio パネルは placeholder |
| AI エフェクト | `ArtoneApp.ai` | `AIEffectsEngine`, `setSpeechRecognizer`, `removeBackground`, `transcribe` | `ai/CLAUDE.md` 明記どおりモデル推論は未実装。`loadModel` は進捗を演じるだけ。`removeBackground` は古典CV、ASR は外部注入前提で注入経路なし |
| キーフレーム/モーショングラフィックス | `ArtoneApp.keyframes`, `ArtoneApp.motionGfx` | `KeyframeAnimator`, `MotionGraphicsEngine`, `createSpringAnimation` | インスタンス化のみ。タイムライン/プレビューへの適用 UI なし |
| プロキシワークフロー | `ArtoneApp.proxy` | `ProxyWorkflow`, `PROXY_PRESETS`, `proxyEditing` | beginner で `proxyEditing: true` になるが、生成/切替を呼ぶ製品経路は無い |
| WebCodecs/コーデックルーティング | `ArtoneApp.video` / import path | `VideoPipeline`, `planFileProcessing`, `resolveRoutingCodec`, `DEMUXABLE_EXTENSIONS` | import 後に route を判定してログするが、FFmpeg WASM transcode 実行は無い。MP4/M4V/MOV/MKV/WebM は Mediabunny で demux 可能 |
| プロジェクト/素材の永続化 | `ArtoneApp.project` / save/import | `ProjectManager`, `PROJECT_SCHEMA_VERSION`, `persistImportedMedia`, `restorePersistedMedia` | 素材 blob は IndexedDB 保存される。ただし React が使う headless `initialize()` は `restorePersistedMedia` を呼ばない (legacy `init(container)` のみ) |
| プラグイン実行 | `ArtoneApp.plugins` / module import | `PluginManager`, `PluginBridge`, `BUILTIN_PLUGINS`, `runPlugin` | `PluginManager` は生成されるが UI から install/run できない。`PluginBridge` は `ArtoneApp` に無い。JS plugin は sandboxed worker、timeout 5秒。`BUILTIN_PLUGINS` の `/plugins/*.wasm` に対応する配布ファイルは repo 内に見つからない |
| 協調編集 | `ArtoneApp.collab` | `CollaborationEngine`, `connect`, `updateCursor` | `collab/CLAUDE.md` 明記どおり凍結/未実装。CRDT 同期や signaling は無く、`connect` はローカル状態のみ |
| OTIO/EDL/FCPXML | module import / tests | `OTIOExporter`, `OTIOImporter`, `EDLExporter`, `FCPXMLExporter` | 実装のみ。`cmd-otio` は no-op。製品 UI から import/export できない |
| スコープ解析/性能監視/自動品質 | `ArtoneApp.scopes`, `ArtoneApp.perf`, `ArtoneApp.autoQuality` | `ScopesManager`, `PerformanceMonitor`, `AutoQualityAdjuster` | インスタンスはあるが React headless init では scopes 有効化/解析ループが走らず、UI は placeholder |
| ベンチ/退行検出 | CLI `npm run bench` | `BenchmarkRunner`, `RegressionDetector`, `standardBenchmarks` | 開発者向け。製品 UI なし。最新の実測値は本稿では未検証 |
| SBOM/CVE/供給網監査 | CLI `npm run sbom` / `npm run sbom:online` | `SBOMGenerator`, `VulnerabilityScanner`, `OSVClient` | 開発者向け。online variant は OSV 問い合わせ |
| WCAG 監査 | CLI `npm run test:a11y` | `A11yAuditor`, `build:a11y`, `tests/a11y.spec.ts` | 監査バンドル生成後に Playwright で実行。`npm run test:e2e` 全体にも a11y spec が含まれる |
| Electron パッケージ | `desktop/` で `npm run dist:win` / `dist:mac` / `dist:linux` | `desktop/main.js`, `artone-desktop` | root web `dist/` を包む殻。Web 本体は変更しない設計。実配布物の動作は未検証 |
| OS別インストーラ判定 | module import | `detectInstallTarget`, `validateInstallUrl` | `install/CLAUDE.md` 明記どおり孤立コード。どの script/UI からも呼ばれない |
| コア時間/フレームユーティリティ | module import / tests | `VideoDecoderStream`, `VideoEncoderStream`, `makeFrameRate`, `framesToSeconds`, `RingBuffer` | 低水準基盤。一部は他モジュールから利用されるが、独立したユーザー機能ではない |

## 2. 核の流れ — 最初の成功まで

ここでの「最初の成功」は、初回起動から実メディアを取り込み、タイムラインにクリップが乗り、プレビューに実映像が出ること。成功判定は `timeline-clip` が1件見えることと `preview-video.readyState === 4`。

### 実測値 (初回起動を含む)

計測条件: Chromium headless shell、Vite dev server (`http://127.0.0.1:4000/`)、locale `en-US`、320×240・約1秒の WebM をブラウザ内生成。ページロード直後からのユーザー操作を数えた。素材生成時間は操作数に含めない。2026-12-12 の最新計測では **6操作**、最初の成功まで約 **7.8秒** ( elapsed time は環境依存の参考値 )。

| # | 操作 | 画面/識別子 |
|---:|---|---|
| 1 | 経験レベルを選ぶ (計測では Intermediate) | `ExperienceLevel` / `firstRun.levelIntermediate` |
| 2 | Blank テンプレートを選ぶ | `TEMPLATE_CONFIGS` の `id: 'blank'` |
| 3 | メディアドロップ面をクリックして file picker を開く | `IMPORT_FILE_ACCEPT` を使う初回画面の input |
| 4 | picker で WebM ファイルを選ぶ | native file chooser (自動化では `File` 設定) |
| 5 | Start Editing を押す | `firstRun.startEditing` |
| 6 | 取り込まれたメディアを選ぶ | `data-testid="media-item"` |

この時点で `data-testid="timeline-clip"` が1件、`data-testid="preview-video"` が `readyState === 4` だった。

計測中の観察: Vite dev 環境では console に `RecoveryManager` の `Failed to save snapshot: InvalidStateError ... The database connection is closing` が1回出た。映像表示とクリップ生成は成功した。原因確定と production 再現は未検証。

### 設計上の値 (初回セットアップ済み)

localStorage に `artone-first-run-done` がある状態では、設計上は **2操作** で同じ成功へ到る。

| # | 操作 | 根拠 |
|---:|---|---|
| 1 | Import ボタン/file input またはドラッグ&ドロップで1ファイル入れる | `handleImport` が `importFile` 後に `addClipCommand` で自動配置 |
| 2 | `media-item` をクリックして選択 | `PreviewPane` は選択中 item を表示 |

これはコードから数えた設計上の値で、独立実測はしていない。`tests/e2e.spec.ts` は同じ成功条件 (media item → timeline clip → preview video) を自動検証するが、初回画面は Skip で抜けるため操作数は別経路。

### テンプレート別の初期値 (コード実測)

| template id | 解像度 | fps | track 数 |
|---|---:|---:|---:|
| `youtube` | 1920×1080 | 30 | 3 |
| `short` | 1080×1920 | 30 | 2 |
| `film` | 3840×2160 | 24 | 5 |
| `blank` | 1920×1080 | 30 | 1 |

## 3. 上限と定数

### 3.1 UI/編集の実効値

| 項目 | 値 | 識別子/根拠 | 備考 |
|---|---:|---|---|
| クリップ最小尺 | 0.05秒 | `MIN_CLIP_DURATION` | 左右トリムでこれ以下にするジェスチャは無効 |
| クリップ端 hit zone | 6px | `CLIP_EDGE_PX` | 左右端で resize、中央で move |
| タイムライン表示ズーム | 5–500 px/秒 | `TimelineView` wheel handler | Ctrl/Cmd+wheel、倍率 `1.15`、初期 state は100 |
| ルーラー目盛間隔 | 5秒/1秒/0.5秒 | `pxPerSecond < 20 ? 5 : pxPerSecond < 50 ? 1 : 0.5` | 表示密度に応じて切替 |
| プレビュー追従シーク閾値 | 0.25秒 | `SEEK_SYNC_THRESHOLD_SEC` | これ以下のズレでは `<video>.currentTime` を毎フレーム触らない |
| コマンドパレット表示件数 | 12件 | `searchItems` の `.slice(0, 12)` | tier フィルタ後の上位 |
| マグネティックスナップ閾値 | 10px | `snapThreshold` | engine 内。`timeThreshold = snapThreshold / state.zoom` |
| 取り込みメタデータ timeout | 30秒/ファイル | `METADATA_TIMEOUT_MS` | メタデータ取得が返らない container で batch 全体が止まるのを防ぐ |
| FrameSource seek timeout | 10秒 | `SEEK_TIMEOUT_MS` | フレーム取得用 |
| ファイル数/サイズ上限 | 明示的上限なし | `MediaBrowser.importFiles`, `handleImport` | 実効上限はブラウザメモリ/IndexedDB quota依存。未測定 |

### 3.2 受け入れ形式と実効形式

| 層 | 値 | 識別子 | 備考 |
|---|---|---|---|
| picker/drop の accept | `video/*,audio/*,image/*,.srt,.vtt` | `IMPORT_FILE_ACCEPT` | picker は MIME wildcard だが、後段は拡張子で絞る |
| video 拡張子 whitelist | mp4/webm/mov/avi/mkv/m4v/ogv | `VIDEO_EXTENSIONS` | 受理されてもデコード/demux できる保証ではない |
| audio 拡張子 whitelist | mp3/wav/ogg/aac/m4a/flac/wma | `AUDIO_EXTENSIONS` | 実再生可否はブラウザ依存 |
| image 拡張子 whitelist | jpg/jpeg/png/gif/webp/bmp/svg | `IMAGE_EXTENSIONS` | — |
| ブラウザ内 demux 可能 container | mp4/m4v/mov/mkv/webm | `DEMUXABLE_EXTENSIONS`, `NATIVE_CONTAINERS` | 両者の一致は `tests/codec-router.test.ts` が固定 |
| FFmpeg 必須と分類される container | mxf/avi/flv/ts/m2ts | `FFMPEG_CONTAINERS` | ただし FFmpeg WASM 実行経路は未配線 |
| 字幕の製品 import | srt/vtt | `CaptionImportFormat`, `captionFormatFromFileName` | `CaptionManager` には `importASS` もあるが製品 path は通らない |

### 3.3 永続化/履歴/リカバリ

| 項目 | 既定値/実効値 | 識別子 | 備考 |
|---|---|---|---|
| RecoveryManager 自体の自動保存既定 | 30秒 | `autoSaveInterval: 30000` | クラス既定 |
| React 初回設定の自動保存間隔 | pro: 120秒、その他: 60秒 | `configFromFirstRun` | 実際の React path ではこちらが `RecoveryManager` に渡る |
| recovery snapshot 最大数 | 50 | `maxSnapshots` | 1未満にはできない |
| recovery snapshot 保持期間 | 7日 | `maxAge` | `7 * 24 * 60 * 60 * 1000` |
| history 最大コマンド数 | 1000 | `maxCommands` | — |
| history merge window | 500ms | `mergeWindow` | 連続編集をまとめる窓 |
| project schema version | 1 | `PROJECT_SCHEMA_VERSION` | forward-only migration 前提 |
| project 既定 | 1920×1080, 30fps, 48kHz, rec709, 8bit | `DEFAULT_SETTINGS` | 初回テンプレートはこれを上書きする場合がある |
| 履歴の永続化範囲 | position/metadata のみ | `loadFromDB` / `undo/CLAUDE.md` | Command 本体は復元されない。リロード後に見かけの position と実 undo 能力がずれうる |

### 3.4 エクスポート

`EXPORT_PRESETS` は8件。`DEFAULT_MAX_ENCODE_QUEUE` は8、`awaitEncoderQueueBelow` の timeout は10秒。

| preset id | format | 解像度 | fps | video bitrate | audio bitrate | 現行実効 |
|---|---|---:|---:|---:|---:|---|
| `youtube-4k` | mp4 | 3840×2160 | 60 | 45,000,000 | 320,000 | mp4/webm なので unsupported error にはならない。実エンコード可否は本稿では未検証。単一素材の packet copy では解像度/bitrate は素材依存 |
| `youtube-1080p` | mp4 | 1920×1080 | 60 | 12,000,000 | 256,000 | 既定 preset。実エンコード可否は未検証 |
| `twitter` | mp4 | 1280×720 | 30 | 5,000,000 | 128,000 | 実エンコード可否は未検証 |
| `instagram-feed` | mp4 | 1080×1080 | 30 | 5,000,000 | 128,000 | 実エンコード可否は未検証 |
| `instagram-reels` | mp4 | 1080×1920 | 30 | 8,000,000 | 128,000 | 実エンコード可否は未検証 |
| `webm-vp9` | webm | 1920×1080 | 30 | 8,000,000 | 192,000 | 実エンコード可否は未検証 |
| `gif` | gif | 480×270 | 15 | 0 | 0 | 現行 `exportProject` は mp4/webm 以外を unsupported error にする |
| `proxy` | mp4 | 640×360 | 30 | 1,000,000 | 64,000 | mp4/webm なので unsupported error にはならない。実エンコード可否は未検証 |

再レンダリング経路 `renderTimeline` は width/height/fps/bitrate/audioBitrate を使う。packet copy 経路 `exportMediaFile` はコンテナ変換と trim が主で、preset の解像度・codec・bitrate を強制しない。

### 3.5 未配線モジュール側の定数

これらはコードにある値だが、対応機能が製品 UI に配線されていない限り実効値ではない。

| 項目 | 値 | 識別子 | 状態 |
|---|---:|---|---|
| Frame cache hot/warm | 300/900 frame | `FrameCache` default config | `RenderBackend` 未初期化のため実効未確認 |
| Frame cache memory cap | 512MiB | `maxBytes: 512 * 1024 * 1024` | 同上 |
| Frame cache sink | frame 0 | `sinkFrames: [0]` | 同上 |
| Auto quality scale | 0.25–1.0 | `AutoQualityAdjuster` | 未配線 |
| Proxy presets | 1.0/0.5/0.25/0.125 | `PROXY_PRESETS` | 生成呼び出しなし |
| Proxy auto threshold | width 3840 | `autoGenerateThreshold` | 同上 |
| Proxy concurrency/storage | 2 / 10,000MB | `maxConcurrent`, `storageQuotaMB` | 同上 |
| Plugin execution timeout | 5秒 | `Plugin execution timeout` | Plugin run UI なし。API timeout は実装済み |
| Collaboration offline queue | 1000件 | `maxQueue` | collaboration は凍結/未実装 |
| Cursor awareness throttle | 50ms | `cursorThrottleMs` | 同上 |
| Caption readability default | 42 chars/line, 2 lines, 17 cps, 1.0s min, 0.04s gap | `PROFILES` / `ReadabilityOptions` | API 値。netflix/custom の既定。youtube は20 cps・0.8s |

## 4. 確かめ方

### 4.1 この地図の追加がテスト不変条件と衝突しないこと

追加前に tests 配下を `readdir` / `FEATURE-MAP` / file-existence 系で grep し、`tests/build-config.test.ts` を読んだ。同テストは root の**ディレクトリ**と各ディレクトリの `CLAUDE.md` を対象にしており、root 直下ファイルの一覧を固定していない。したがって root に `FEATURE-MAP.md` を1件追加してもこの不変条件には触れない。

再確認例:

```sh
rg -n "FEATURE-MAP|readdir|existsSync|toMatchSnapshot" tests
sed -n '1,220p' tests/build-config.test.ts
```

### 4.2 識別子の実在確認

この地図の識別子は source/test に対する文字列検索で確認できる。例:

```sh
rg -n "FirstRunExperience|TEMPLATE_CONFIGS|artone-first-run-done" app
rg -n "IMPORT_FILE_ACCEPT|acceptsFile|data-testid=\"file-input\"" app tests
rg -n "MIN_CLIP_DURATION|CLIP_EDGE_PX|SEEK_SYNC_THRESHOLD_SEC" app
rg -n "createDefaultCommands|cmd-cut|slice\(0, 12\)" app/command-palette.tsx
rg -n "EXPORT_PRESETS|DEFAULT_MAX_ENCODE_QUEUE|awaitEncoderQueueBelow" export/export-engine.ts
rg -n "MAX_COMMANDS|maxCommands|mergeWindow" undo/history-manager.ts
rg -n "class RenderBackend|initialize\(|renderLayers\(" render app
rg -n "restorePersistedMedia|async initialize\(" app/main.ts
```

`RenderBackend.initialize` の呼び出し有無、collab の `yjs` import 有無、AI の `loadModel` 実装など、否定的な事実は次で確認できる。

```sh
rg -n "render\.initialize|renderLayers\(" app || true
rg -n "from ['\"]yjs|from ['\"]y-webrtc" collab || true
sed -n '1,120p' ai/CLAUDE.md
sed -n '1,120p' collab/CLAUDE.md
```

### 4.3 核の流れの再測定

手動/ブラウザ自動化のどちらでもよい。操作数の定義を変えないこと: ページを開く操作は数えず、画面内のクリック・ファイル選択・開始ボタン・選択だけを数える。

1. `npm run dev -- --host 127.0.0.1 --port 4000` で dev server を起動する。
2. localStorage `artone-first-run-done` と `artone-level` が無い新規 profile/incognito で `http://127.0.0.1:4000/` を開く。
3. §2 の6操作を実行する。素材は短い WebM でよい (計測では 320×240, 約1秒)。
4. 成功条件を DOM で確認する: `[data-testid="timeline-clip"]` が1件以上、`[data-testid="preview-video"]` が見え、`readyState === 4`。
5. 自動化する場合は Playwright の filechooser/file input と `data-testid` を使う。既存の `tests/e2e.spec.ts` は別経路 (Skip で editor に入り、`file-input` へ生成動画を流す) だが、同じ成功条件を検証する。

### 4.4 テスト全走

```sh
npx vitest run                 # tests/**/*.test.ts (jsdom)
npm run build                  # test:e2e の preview 対象 dist を作る
npm run build:a11y             # a11y spec が inject する dist/a11y-bundle.js を作る
npm run test:e2e               # tests/**/*.spec.ts を Playwright の5 project で実行
```

補助確認:

```sh
npm run typecheck
npm run bench                  # ベンチ値そのものを再測定する場合。本稿の数値は未検証
npm run sbom                   # SBOM/CVE 静的監査。online OSV は未検証
```

### 4.5 未確認とするもの

以下はこの地図作成時に実機・実配備で再測定していない。値や動作を必要とする場合は個別に測ること。

- 実 GPU/実ブラウザでの 60fps、frametime variance、GPU メモリリーク、各 GPU vendor 差
- 大容量/長時間メディアの import・export・IndexedDB quota の実効上限
- mp4/webm 以外を含む codec/container 別の実デコード成功率 (特に avi/ogv/flac/wma 等)
- `renderTimeline` を使った複数クリップ export の品質・速度・音声制約の実機検証
- Service Worker 登録後の offline 動作、Cloudflare Pages/Electron 実配布物
- bench の現在値と regression 判定、a11y/AAA、CVE zero の現時点での達成
- AI モデル推論、協調編集、プラグイン marketplace、VST/AU 実互換 (実装前/凍結を含む)
