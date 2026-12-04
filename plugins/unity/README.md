# Unity WebGL Plugin (`@gp/unity-plugin`)

Unity WebGL integration for `window.GPSDK` across all v1 modules (`core`, `game`, `ad`, `banner`, `user`, `achievements`, `data`, `leaderboard`).

## Contents

- `Assets/Plugins/WebGL/GPSDK.jslib`: Emscripten JS glue wrapping `window.GPSDK` with safe pointer/SDK guards and `SendMessage` callbacks.
- `Assets/Scripts/GPSDK/`:
  - `GPSDK.cs`: Static C# API (`GP.SDK.GPSDK`) mirroring `window.GPSDK`.
  - `GPSDKBridge.cs`: `MonoBehaviour` receiver, `#if UNITY_WEBGL && !UNITY_EDITOR` `[DllImport("__Internal")]` externs, Editor mock fallback, and automatic `Time.timeScale` / `AudioListener.pause` handling during ads.
  - `GPSDKTypes.cs`: Serializable DTOs, enums, banner size helpers, and exceptions.
- `Assets/WebGLTemplates/KineticPlay/index.html`: Full-bleed dark Unity WebGL template loading `{{{ SDK_URL }}}` (with `/sdk.js` fallback) before `createUnityInstance`.

## Installation

1. Copy the contents of `plugins/unity/Assets/` into your Unity project's `Assets/` folder:
   - `Assets/Plugins/WebGL/GPSDK.jslib`
   - `Assets/Scripts/GPSDK/*.cs`
   - `Assets/WebGLTemplates/KineticPlay/index.html`
2. Open **Edit > Project Settings > Player > WebGL**.

## Unity WebGL Build Settings (SPEC 3.2)

Configure **Player Settings > WebGL** to match the portal's `game-edge` hosting headers and build inspector:

1. **Resolution and Presentation > WebGL Template**: Select **KineticPlay**.
   - To inject a specific portal SDK URL at build time, define the `SDK_URL` custom template property (matching the environment's `SDK_URL`, e.g. `http://g-sample.games.localhost:8787/sdk.js` for local dev or the production CDN URL). If omitted, the template falls back to `/sdk.js`.
   - Do not add third-party ad SDK scripts or undeclared external links inside `index.html`; the Studio upload validator rejects builds with undeclared origins or blocked ad domains.
2. **Publishing Settings > Compression Format**: Choose **Brotli** (`.br`) or **Gzip** (`.gz`), or **Disabled**.
   - **Decompression Fallback**: Keep **unchecked (disabled)**. The portal's `game-edge` server and R2 hosting serve `.br` with `Content-Encoding: br`, `.gz` with `Content-Encoding: gzip`, and `.wasm` with `Content-Type: application/wasm` directly for streaming instantiation.
3. **Scripting / Memory**:
   - The portal serves game frames with `script-src 'self' <SDK_URL> 'unsafe-eval' 'wasm-unsafe-eval'`.
   - Declare any external game backend API origins in Studio game settings so they are included in `connect-src`.
4. **ZIP Packaging**:
   - Zip the contents of your WebGL build output folder so `index.html`, `Build/`, and `TemplateData/` (if any) sit at the **root** of the `.zip` archive (not nested inside an extra directory).

## C# Quickstart

```csharp
using GP.SDK;
using UnityEngine;

public class GameBoot : MonoBehaviour
{
    private async void Start()
    {
        GPSDK.Game.SettingsChanged += settings =>
        {
            AudioListener.pause = settings.muteAudio;
        };

        GPSDK.User.AuthChanged += user =>
        {
            Debug.Log(user != null ? $"Signed in: {user.username}" : "Signed out");
        };

        await GPSDK.InitAsync();
        await GPSDK.Game.LoadingStartAsync();

        // Finish loading assets...
        await GPSDK.Game.LoadingStopAsync();
        await GPSDK.Game.GameplayStartAsync();
    }

    public void ShowRewardedAd()
    {
        // AutoPauseOnAd (enabled by default) sets Time.timeScale = 0 and AudioListener.pause = true
        // between OnStarted and OnFinished/OnError.
        GPSDK.Ad.RequestAd(
            GPSDKAdPlacement.Rewarded,
            onStarted: () => Debug.Log("Ad started"),
            onFinished: () => Debug.Log("Grant reward"),
            onError: code => Debug.LogWarning($"Ad unavailable: {code}")
        );
    }
}
```

## Verification

### Automated `.jslib` unit tests

From the repository root:

```sh
pnpm exec eslint plugins/unity
pnpm --dir plugins/unity typecheck
pnpm --dir plugins/unity test
```

### Manual Unity WebGL verification

1. Create a test Unity scene with a `MonoBehaviour` calling `GPSDK.InitAsync()`, `GPSDK.Game.LoadingStartAsync()`, `GPSDK.Game.LoadingStopAsync()`, `GPSDK.Game.GameplayStartAsync()`, `GPSDK.Ad.RequestAd(GPSDKAdPlacement.Rewarded, ...)`, `GPSDK.Achievements.UnlockAsync(...)`, `GPSDK.Data.SetItemAsync(...)`, and `GPSDK.Leaderboard.SubmitScoreAsync(...)`.
2. Verify in the **Unity Editor** (Play Mode): `GPSDKBridge` runs the in-memory Editor mock, logs lifecycle calls, and pauses/restores `Time.timeScale` and `AudioListener.pause` during simulated ads.
3. Build for **WebGL** using the **KineticPlay** template (Brotli or Gzip with **Decompression Fallback** disabled) with `SDK_URL` set to your local or staging SDK URL.
4. Test locally with `?useLocalSdk=true` (or upload the root-level ZIP via Studio -> Admin QA preview) and confirm in the browser console/portal preview that `init`, `loadingStop`, `gameplayStart`, ad pause/resume, and audio mute updates work end-to-end.
