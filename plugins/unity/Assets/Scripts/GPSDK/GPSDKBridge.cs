using System;
using System.Collections.Generic;
using System.Threading.Tasks;
#if UNITY_WEBGL && !UNITY_EDITOR
using System.Runtime.InteropServices;
#else
using System.Collections;
#endif
using UnityEngine;

namespace GP.SDK
{
    /// <summary>
    /// MonoBehaviour bridge connecting C# calls to GPSDK.jslib in WebGL builds,
    /// receiving SendMessage callbacks, and simulating behavior inside the Unity Editor.
    /// </summary>
    public sealed class GPSDKBridge : MonoBehaviour
    {
        private const string BridgeObjectName = "__GPSDKBridge";

        private static GPSDKBridge _instance;

        [Header("Ad Lifecycle")]
        [Tooltip("Automatically sets Time.timeScale = 0 and AudioListener.pause = true while an ad is active.")]
        [SerializeField] private bool autoPauseOnAd = true;

#if !UNITY_WEBGL || UNITY_EDITOR
        [Header("Editor Mock Settings")]
        [SerializeField] private bool editorMuteAudio;
        [SerializeField] private bool editorSimulateAdblock;
        [SerializeField] private bool editorUserAccountAvailable = true;
        [SerializeField] private bool editorStartSignedIn;
        [SerializeField] private bool editorSimulateAdError;
        [SerializeField] private GPSDKAdError editorSimulatedAdErrorCode = GPSDKAdError.Unfilled;
        [SerializeField] private float editorAdDurationSeconds = 0.3f;
#endif

        private readonly Dictionary<string, Action<string>> _pending = new Dictionary<string, Action<string>>();
        private readonly Dictionary<string, AdPendingState> _pendingAds = new Dictionary<string, AdPendingState>();

        private int _nextRequestId;
        private bool _initialized;
        private bool _isAdPaused;
        private float _savedTimeScale = 1f;
        private bool _savedAudioPause;
        private GPSDKEnvironment _environment = GPSDKEnvironment.Disabled;
        private GPSDKSystemInfo _systemInfo = new GPSDKSystemInfo();
        private GPSDKSettings _settings = new GPSDKSettings();
        private bool _userAccountAvailable;
        private bool _listenersRegistered;

#if !UNITY_WEBGL || UNITY_EDITOR
        private GPSDKUser _editorUser;
        private readonly Dictionary<string, string> _editorData = new Dictionary<string, string>();
        private readonly Dictionary<string, GPSDKAchievement> _editorAchievements = new Dictionary<string, GPSDKAchievement>();
        private readonly Dictionary<string, double> _editorScores = new Dictionary<string, double>();
        private readonly Dictionary<string, RectInt> _editorBanners = new Dictionary<string, RectInt>();
#endif

        private sealed class AdPendingState
        {
            public GPSDKAdCallbacks Callbacks;
            public TaskCompletionSource<bool> Tcs;
        }

        public static GPSDKBridge Instance
        {
            get
            {
                if (_instance != null) return _instance;

#if UNITY_2023_1_OR_NEWER
                _instance = FindFirstObjectByType<GPSDKBridge>();
#else
                _instance = FindObjectOfType<GPSDKBridge>();
#endif
                if (_instance != null)
                {
                    _instance.name = BridgeObjectName;
                    DontDestroyOnLoad(_instance.gameObject);
                    return _instance;
                }

                var go = new GameObject(BridgeObjectName);
                _instance = go.AddComponent<GPSDKBridge>();
                DontDestroyOnLoad(go);
                return _instance;
            }
        }

        public bool AutoPauseOnAd
        {
            get => autoPauseOnAd;
            set => autoPauseOnAd = value;
        }

        public GPSDKEnvironment Environment
        {
            get
            {
#if UNITY_WEBGL && !UNITY_EDITOR
                return GPSDKParsers.ParseEnvironment(GPSDK_GetEnvironment());
#else
                return _environment;
#endif
            }
        }

        public GPSDKSystemInfo SystemInfo
        {
            get
            {
                EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
                var json = GPSDK_GetSystemInfo();
                if (!string.IsNullOrEmpty(json))
                {
                    _systemInfo = JsonUtility.FromJson<GPSDKSystemInfo>(json);
                }
#endif
                return new GPSDKSystemInfo
                {
                    countryCode = _systemInfo.countryCode,
                    locale = _systemInfo.locale,
                    device = _systemInfo.device,
                    applicationType = _systemInfo.applicationType
                };
            }
        }

        public GPSDKSettings Settings
        {
            get
            {
                EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
                var json = GPSDK_Game_GetSettings();
                if (!string.IsNullOrEmpty(json))
                {
                    _settings = JsonUtility.FromJson<GPSDKSettings>(json);
                }
#endif
                return new GPSDKSettings { muteAudio = _settings.muteAudio };
            }
        }

        public bool IsUserAccountAvailable
        {
            get
            {
                EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
                return GPSDK_User_IsAvailable() != 0;
#else
                return _userAccountAvailable;
#endif
            }
        }

        public event Action<GPSDKSettings> SettingsChanged;
        public event Action<GPSDKUser> AuthChanged;

        private void Awake()
        {
            if (_instance != null && _instance != this)
            {
                Destroy(gameObject);
                return;
            }

            _instance = this;
            name = BridgeObjectName;
            DontDestroyOnLoad(gameObject);
        }

        private void OnDestroy()
        {
            if (_instance == this)
            {
                EndAdPause();
#if UNITY_WEBGL && !UNITY_EDITOR
                if (_listenersRegistered)
                {
                    GPSDK_Game_RemoveSettingsChangeListener();
                    GPSDK_User_RemoveAuthListener();
                    _listenersRegistered = false;
                }
#endif
                _instance = null;
            }
        }

        private string NextRequestId()
        {
            _nextRequestId++;
            return "req_" + _nextRequestId;
        }

        private void EnsureEnabled()
        {
            var env = Environment;
            if (!_initialized || env == GPSDKEnvironment.Disabled)
            {
                throw new GPSDKException("Game SDK is disabled or has not been initialized.");
            }
        }

        private void BeginAdPause()
        {
            if (!autoPauseOnAd || _isAdPaused) return;
            _savedTimeScale = Time.timeScale;
            _savedAudioPause = AudioListener.pause;
            Time.timeScale = 0f;
            AudioListener.pause = true;
            _isAdPaused = true;
        }

        private void EndAdPause()
        {
            if (!_isAdPaused) return;
            Time.timeScale = _savedTimeScale;
            AudioListener.pause = _settings.muteAudio || _savedAudioPause;
            _isAdPaused = false;
        }

        public Task InitAsync()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<bool>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<InitResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res != null && !string.IsNullOrEmpty(res.error)
                        ? res.error
                        : "GPSDK initialization failed."));
                    return;
                }

                _environment = GPSDKParsers.ParseEnvironment(res.environment);
                _systemInfo = res.systemInfo ?? new GPSDKSystemInfo();
                _settings = res.settings ?? new GPSDKSettings();
                _userAccountAvailable = res.userAccountAvailable;
                _initialized = _environment != GPSDKEnvironment.Disabled;

                if (_initialized && !_listenersRegistered)
                {
                    GPSDK_Game_AddSettingsChangeListener(name);
                    GPSDK_User_AddAuthListener(name);
                    _listenersRegistered = true;
                }

                tcs.TrySetResult(true);
            };
            GPSDK_Init(name, reqId);
            return tcs.Task;
#else
            _environment = GPSDKEnvironment.Local;
            _systemInfo = new GPSDKSystemInfo
            {
                countryCode = "ZZ",
                locale = "en",
                device = "desktop",
                applicationType = "browser"
            };
            _settings = new GPSDKSettings { muteAudio = editorMuteAudio };
            _userAccountAvailable = editorUserAccountAvailable;
            if (editorUserAccountAvailable && editorStartSignedIn && _editorUser == null)
            {
                _editorUser = new GPSDKUser { id = "local-player", username = "local-player" };
            }
            _initialized = true;
            _listenersRegistered = true;
            Debug.Log("[GPSDK EditorMock] init -> environment=local");
            return Task.CompletedTask;
#endif
        }

        public Task SendGameEventAsync(string eventName)
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            switch (eventName)
            {
                case "loadingStart":
                    GPSDK_Game_LoadingStart(name, reqId);
                    break;
                case "loadingStop":
                    GPSDK_Game_LoadingStop(name, reqId);
                    break;
                case "gameplayStart":
                    GPSDK_Game_GameplayStart(name, reqId);
                    break;
                case "gameplayStop":
                    GPSDK_Game_GameplayStop(name, reqId);
                    break;
                case "happytime":
                    GPSDK_Game_Happytime(name, reqId);
                    break;
                default:
                    _pending.Remove(reqId);
                    tcs.TrySetException(new GPSDKException("Unknown game event: " + eventName));
                    break;
            }
            return tcs.Task;
#else
            Debug.Log("[GPSDK EditorMock] game." + eventName);
            return Task.CompletedTask;
#endif
        }

        public Task RequestAdAsync(GPSDKAdPlacement placement, GPSDKAdCallbacks callbacks)
        {
            EnsureEnabled();
            var reqId = NextRequestId();
            var state = new AdPendingState
            {
                Callbacks = callbacks,
                Tcs = new TaskCompletionSource<bool>()
            };
            _pendingAds[reqId] = state;

#if UNITY_WEBGL && !UNITY_EDITOR
            GPSDK_Ad_RequestAd(GPSDKParsers.PlacementToString(placement), name, reqId);
#else
            StartCoroutine(SimulateEditorAd(reqId, placement));
#endif
            return state.Tcs.Task;
        }

        public Task<bool> HasAdblockAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<bool>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<BoolResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "hasAdblock failed."));
                    return;
                }
                tcs.TrySetResult(res.value);
            };
            GPSDK_Ad_HasAdblock(name, reqId);
            return tcs.Task;
#else
            return Task.FromResult(editorSimulateAdblock);
#endif
        }

        public Task RequestBannerAsync(string id, int width, int height, int x, int y)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(id)) throw new ArgumentException("Banner id is required.", nameof(id));
            if (!GPSDKBannerSizes.IsSupported(width, height))
            {
                throw new GPSDKException($"Unsupported banner size {width}x{height}. Supported: 300x250, 728x90, 320x50, 300x600.");
            }
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Banner_RequestBanner(id, width, height, x, y, name, reqId);
            return tcs.Task;
#else
            _editorBanners[id] = new RectInt(x, y, width, height);
            Debug.Log($"[GPSDK EditorMock] banner.requestBanner id={id} ({width}x{height} at {x},{y})");
            return Task.CompletedTask;
#endif
        }

        public Task ClearBannerAsync(string id)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(id)) throw new ArgumentException("Banner id is required.", nameof(id));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Banner_ClearBanner(id, name, reqId);
            return tcs.Task;
#else
            _editorBanners.Remove(id);
            Debug.Log($"[GPSDK EditorMock] banner.clearBanner id={id}");
            return Task.CompletedTask;
#endif
        }

        public Task ClearAllBannersAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Banner_ClearAllBanners(name, reqId);
            return tcs.Task;
#else
            _editorBanners.Clear();
            Debug.Log("[GPSDK EditorMock] banner.clearAllBanners");
            return Task.CompletedTask;
#endif
        }

        public Task<GPSDKUser> GetUserAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<GPSDKUser>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<UserResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "getUser failed."));
                    return;
                }
                tcs.TrySetResult(res.hasUser ? res.user : null);
            };
            GPSDK_User_GetUser(name, reqId);
            return tcs.Task;
#else
            if (!_userAccountAvailable || _editorUser == null) return Task.FromResult<GPSDKUser>(null);
            return Task.FromResult(new GPSDKUser { id = _editorUser.id, username = _editorUser.username });
#endif
        }

        public Task<bool> ShowAuthPromptAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<bool>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<BoolResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "showAuthPrompt failed."));
                    return;
                }
                tcs.TrySetResult(res.value);
            };
            GPSDK_User_ShowAuthPrompt(name, reqId);
            return tcs.Task;
#else
            if (!_userAccountAvailable) return Task.FromResult(false);
            if (_editorUser == null)
            {
                _editorUser = new GPSDKUser { id = "local-player", username = "local-player" };
                AuthChanged?.Invoke(new GPSDKUser { id = _editorUser.id, username = _editorUser.username });
            }
            Debug.Log("[GPSDK EditorMock] user.showAuthPrompt -> signed in as local-player");
            return Task.FromResult(true);
#endif
        }

        public Task<string> GetUserTokenAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<string>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<StringResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "getUserToken failed."));
                    return;
                }
                tcs.TrySetResult(res.hasValue ? res.value : null);
            };
            GPSDK_User_GetUserToken(name, reqId);
            return tcs.Task;
#else
            if (!_userAccountAvailable || _editorUser == null) return Task.FromResult<string>(null);
            return Task.FromResult("local-user-token");
#endif
        }

        public Task<GPSDKAchievement> UnlockAchievementAsync(string id)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(id)) throw new ArgumentException("Achievement id is required.", nameof(id));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterAchievementRequest(reqId);
            GPSDK_Achievements_Unlock(id, name, reqId);
            return tcs.Task;
#else
            if (!_editorAchievements.TryGetValue(id, out var ach))
            {
                ach = new GPSDKAchievement { id = id, title = id, target = 1 };
                _editorAchievements[id] = ach;
            }
            ach.unlocked = true;
            ach.unlockedAt = DateTime.UtcNow.ToString("O");
            Debug.Log($"[GPSDK EditorMock] achievements.unlock id={id}");
            return Task.FromResult(ach);
#endif
        }

        public Task<GPSDKAchievement> ProgressAchievementAsync(string id, double value)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(id)) throw new ArgumentException("Achievement id is required.", nameof(id));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterAchievementRequest(reqId);
            GPSDK_Achievements_Progress(id, value, name, reqId);
            return tcs.Task;
#else
            if (!_editorAchievements.TryGetValue(id, out var ach))
            {
                ach = new GPSDKAchievement { id = id, title = id, target = 100 };
                _editorAchievements[id] = ach;
            }
            ach.progress = value;
            if (ach.target > 0 && ach.progress >= ach.target)
            {
                ach.unlocked = true;
                ach.unlockedAt = DateTime.UtcNow.ToString("O");
            }
            Debug.Log($"[GPSDK EditorMock] achievements.progress id={id} value={value}");
            return Task.FromResult(ach);
#endif
        }

        public Task<GPSDKAchievement[]> ListAchievementsAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<GPSDKAchievement[]>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<AchievementListResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "achievements.list failed."));
                    return;
                }
                tcs.TrySetResult(res.items ?? Array.Empty<GPSDKAchievement>());
            };
            GPSDK_Achievements_List(name, reqId);
            return tcs.Task;
#else
            var items = new GPSDKAchievement[_editorAchievements.Count];
            _editorAchievements.Values.CopyTo(items, 0);
            return Task.FromResult(items);
#endif
        }

        public Task<string> GetDataItemAsync(string key)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(key)) throw new ArgumentException("Data key is required.", nameof(key));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<string>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<StringResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "data.getItem failed."));
                    return;
                }
                tcs.TrySetResult(res.hasValue ? res.value : null);
            };
            GPSDK_Data_GetItem(key, name, reqId);
            return tcs.Task;
#else
            _editorData.TryGetValue(key, out var value);
            return Task.FromResult(value);
#endif
        }

        public Task SetDataItemAsync(string key, string value)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(key)) throw new ArgumentException("Data key is required.", nameof(key));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Data_SetItem(key, value ?? string.Empty, name, reqId);
            return tcs.Task;
#else
            _editorData[key] = value ?? string.Empty;
            return Task.CompletedTask;
#endif
        }

        public Task RemoveDataItemAsync(string key)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(key)) throw new ArgumentException("Data key is required.", nameof(key));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Data_RemoveItem(key, name, reqId);
            return tcs.Task;
#else
            _editorData.Remove(key);
            return Task.CompletedTask;
#endif
        }

        public Task ClearDataAsync()
        {
            EnsureEnabled();
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterVoidRequest(reqId);
            GPSDK_Data_Clear(name, reqId);
            return tcs.Task;
#else
            _editorData.Clear();
            return Task.CompletedTask;
#endif
        }

        public Task<GPSDKLeaderboardSubmitResult> SubmitScoreAsync(string boardId, double score)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(boardId)) throw new ArgumentException("Leaderboard id is required.", nameof(boardId));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = new TaskCompletionSource<GPSDKLeaderboardSubmitResult>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<LeaderboardSubmitResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "leaderboard.submitScore failed."));
                    return;
                }
                tcs.TrySetResult(new GPSDKLeaderboardSubmitResult
                {
                    Rank = res.rank,
                    Score = res.score,
                    RawJson = res.rawJson
                });
            };
            GPSDK_Leaderboard_SubmitScore(boardId, score, name, reqId);
            return tcs.Task;
#else
            _editorScores[boardId] = score;
            Debug.Log($"[GPSDK EditorMock] leaderboard.submitScore board={boardId} score={score}");
            return Task.FromResult(new GPSDKLeaderboardSubmitResult { Rank = 1, Score = score, RawJson = string.Empty });
#endif
        }

        public Task<GPSDKLeaderboardEntry[]> GetLeaderboardTopAsync(string boardId, int limit)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(boardId)) throw new ArgumentException("Leaderboard id is required.", nameof(boardId));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterLeaderboardListRequest(reqId);
            GPSDK_Leaderboard_GetTop(boardId, limit, name, reqId);
            return tcs.Task;
#else
            return Task.FromResult(BuildEditorEntries(boardId));
#endif
        }

        public Task<GPSDKLeaderboardEntry[]> GetLeaderboardAroundAsync(string boardId)
        {
            EnsureEnabled();
            if (string.IsNullOrEmpty(boardId)) throw new ArgumentException("Leaderboard id is required.", nameof(boardId));
#if UNITY_WEBGL && !UNITY_EDITOR
            var reqId = NextRequestId();
            var tcs = RegisterLeaderboardListRequest(reqId);
            GPSDK_Leaderboard_GetAround(boardId, name, reqId);
            return tcs.Task;
#else
            return Task.FromResult(BuildEditorEntries(boardId));
#endif
        }

        private TaskCompletionSource<bool> RegisterVoidRequest(string reqId)
        {
            var tcs = new TaskCompletionSource<bool>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<VoidResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "GPSDK operation failed."));
                    return;
                }
                tcs.TrySetResult(true);
            };
            return tcs;
        }

        private TaskCompletionSource<GPSDKAchievement> RegisterAchievementRequest(string reqId)
        {
            var tcs = new TaskCompletionSource<GPSDKAchievement>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<AchievementResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "Achievement operation failed."));
                    return;
                }
                tcs.TrySetResult(res.achievement ?? new GPSDKAchievement());
            };
            return tcs;
        }

        private TaskCompletionSource<GPSDKLeaderboardEntry[]> RegisterLeaderboardListRequest(string reqId)
        {
            var tcs = new TaskCompletionSource<GPSDKLeaderboardEntry[]>();
            _pending[reqId] = json =>
            {
                var res = JsonUtility.FromJson<LeaderboardListResponse>(json);
                if (res == null || !res.ok)
                {
                    tcs.TrySetException(new GPSDKException(res?.error ?? "Leaderboard operation failed."));
                    return;
                }
                tcs.TrySetResult(res.entries ?? Array.Empty<GPSDKLeaderboardEntry>());
            };
            return tcs;
        }

        private void DispatchPending(string json)
        {
            if (string.IsNullOrEmpty(json)) return;
            var envelope = JsonUtility.FromJson<VoidResponse>(json);
            if (envelope == null || string.IsNullOrEmpty(envelope.requestId)) return;
            if (_pending.TryGetValue(envelope.requestId, out var handler))
            {
                _pending.Remove(envelope.requestId);
                handler(json);
            }
        }

        // --- SendMessage receivers invoked by GPSDK.jslib ---

        public void OnInitResponse(string json) => DispatchPending(json);
        public void OnVoidResponse(string json) => DispatchPending(json);
        public void OnBoolResponse(string json) => DispatchPending(json);
        public void OnStringResponse(string json) => DispatchPending(json);
        public void OnUserResponse(string json) => DispatchPending(json);
        public void OnAchievementResponse(string json) => DispatchPending(json);
        public void OnAchievementListResponse(string json) => DispatchPending(json);
        public void OnLeaderboardSubmitResponse(string json) => DispatchPending(json);
        public void OnLeaderboardListResponse(string json) => DispatchPending(json);

        public void OnAdEvent(string json)
        {
            if (string.IsNullOrEmpty(json)) return;
            var msg = JsonUtility.FromJson<AdEventMessage>(json);
            if (msg == null || string.IsNullOrEmpty(msg.requestId)) return;
            if (!_pendingAds.TryGetValue(msg.requestId, out var state)) return;

            var eventName = !string.IsNullOrEmpty(msg.@event) ? msg.@event : msg.eventType;
            switch (eventName)
            {
                case "started":
                    BeginAdPause();
                    state.Callbacks?.OnStarted?.Invoke();
                    break;
                case "finished":
                    _pendingAds.Remove(msg.requestId);
                    EndAdPause();
                    state.Callbacks?.OnFinished?.Invoke();
                    state.Tcs.TrySetResult(true);
                    break;
                case "error":
                    _pendingAds.Remove(msg.requestId);
                    EndAdPause();
                    state.Callbacks?.OnError?.Invoke(GPSDKParsers.ParseAdError(msg.error));
                    state.Tcs.TrySetResult(false);
                    break;
            }
        }

        public void OnSettingsChanged(string json)
        {
            if (string.IsNullOrEmpty(json)) return;
            var next = JsonUtility.FromJson<GPSDKSettings>(json);
            if (next == null) return;
            _settings = next;
            if (!_isAdPaused)
            {
                AudioListener.pause = next.muteAudio;
            }
            SettingsChanged?.Invoke(new GPSDKSettings { muteAudio = next.muteAudio });
        }

        public void OnAuthChanged(string json)
        {
            if (string.IsNullOrEmpty(json)) return;
            var payload = JsonUtility.FromJson<AuthChangedMessage>(json);
            if (payload == null) return;
            AuthChanged?.Invoke(payload.hasUser ? payload.user : null);
        }

#if !UNITY_WEBGL || UNITY_EDITOR
        private IEnumerator SimulateEditorAd(string reqId, GPSDKAdPlacement placement)
        {
            Debug.Log("[GPSDK EditorMock] ad.requestAd placement=" + placement);
            if (editorSimulateAdError)
            {
                OnAdEvent(JsonUtility.ToJson(new AdEventMessage
                {
                    requestId = reqId,
                    @event = "error",
                    error = editorSimulatedAdErrorCode.ToString().Substring(0, 1).ToLowerInvariant()
                        + editorSimulatedAdErrorCode.ToString().Substring(1)
                }));
                yield break;
            }

            OnAdEvent(JsonUtility.ToJson(new AdEventMessage { requestId = reqId, @event = "started", error = "" }));
            yield return new WaitForSecondsRealtime(Mathf.Max(0.05f, editorAdDurationSeconds));
            OnAdEvent(JsonUtility.ToJson(new AdEventMessage { requestId = reqId, @event = "finished", error = "" }));
        }

        private GPSDKLeaderboardEntry[] BuildEditorEntries(string boardId)
        {
            if (!_editorScores.TryGetValue(boardId, out var score))
            {
                return Array.Empty<GPSDKLeaderboardEntry>();
            }
            return new[]
            {
                new GPSDKLeaderboardEntry
                {
                    rank = 1,
                    userId = _editorUser != null ? _editorUser.id : "local-player",
                    username = _editorUser != null ? _editorUser.username : "local-player",
                    score = score,
                    createdAt = DateTime.UtcNow.ToString("O")
                }
            };
        }
#endif

#if UNITY_WEBGL && !UNITY_EDITOR
        [DllImport("__Internal")] private static extern void GPSDK_Init(string goName, string reqId);
        [DllImport("__Internal")] private static extern int GPSDK_IsAvailable();
        [DllImport("__Internal")] private static extern string GPSDK_GetEnvironment();
        [DllImport("__Internal")] private static extern string GPSDK_GetSystemInfo();

        [DllImport("__Internal")] private static extern void GPSDK_Game_LoadingStart(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Game_LoadingStop(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Game_GameplayStart(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Game_GameplayStop(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Game_Happytime(string goName, string reqId);
        [DllImport("__Internal")] private static extern string GPSDK_Game_GetSettings();
        [DllImport("__Internal")] private static extern int GPSDK_Game_AddSettingsChangeListener(string goName);
        [DllImport("__Internal")] private static extern void GPSDK_Game_RemoveSettingsChangeListener();

        [DllImport("__Internal")] private static extern void GPSDK_Ad_RequestAd(string placement, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Ad_HasAdblock(string goName, string reqId);

        [DllImport("__Internal")] private static extern void GPSDK_Banner_RequestBanner(string id, int width, int height, int x, int y, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Banner_ClearBanner(string id, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Banner_ClearAllBanners(string goName, string reqId);

        [DllImport("__Internal")] private static extern int GPSDK_User_IsAvailable();
        [DllImport("__Internal")] private static extern void GPSDK_User_GetUser(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_User_ShowAuthPrompt(string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_User_GetUserToken(string goName, string reqId);
        [DllImport("__Internal")] private static extern int GPSDK_User_AddAuthListener(string goName);
        [DllImport("__Internal")] private static extern void GPSDK_User_RemoveAuthListener();

        [DllImport("__Internal")] private static extern void GPSDK_Achievements_Unlock(string id, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Achievements_Progress(string id, double value, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Achievements_List(string goName, string reqId);

        [DllImport("__Internal")] private static extern void GPSDK_Data_GetItem(string key, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Data_SetItem(string key, string value, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Data_RemoveItem(string key, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Data_Clear(string goName, string reqId);

        [DllImport("__Internal")] private static extern void GPSDK_Leaderboard_SubmitScore(string boardId, double score, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Leaderboard_GetTop(string boardId, int limit, string goName, string reqId);
        [DllImport("__Internal")] private static extern void GPSDK_Leaderboard_GetAround(string boardId, string goName, string reqId);
#endif
    }
}
