using System;
using System.Threading.Tasks;

namespace GP.SDK
{
    /// <summary>
    /// Public Unity C# entrypoint wrapping window.GPSDK across all v1 modules.
    /// </summary>
    public static class GPSDK
    {
        public static Task InitAsync() => GPSDKBridge.Instance.InitAsync();

        public static GPSDKEnvironment Environment => GPSDKBridge.Instance.Environment;

        public static GPSDKSystemInfo SystemInfo => GPSDKBridge.Instance.SystemInfo;

        public static bool AutoPauseOnAd
        {
            get => GPSDKBridge.Instance.AutoPauseOnAd;
            set => GPSDKBridge.Instance.AutoPauseOnAd = value;
        }

        public static class Game
        {
            public static GPSDKSettings Settings => GPSDKBridge.Instance.Settings;

            public static event Action<GPSDKSettings> SettingsChanged
            {
                add => GPSDKBridge.Instance.SettingsChanged += value;
                remove => GPSDKBridge.Instance.SettingsChanged -= value;
            }

            public static Task LoadingStartAsync() => GPSDKBridge.Instance.SendGameEventAsync("loadingStart");
            public static void LoadingStart() => _ = LoadingStartAsync();

            public static Task LoadingStopAsync() => GPSDKBridge.Instance.SendGameEventAsync("loadingStop");
            public static void LoadingStop() => _ = LoadingStopAsync();

            public static Task GameplayStartAsync() => GPSDKBridge.Instance.SendGameEventAsync("gameplayStart");
            public static void GameplayStart() => _ = GameplayStartAsync();

            public static Task GameplayStopAsync() => GPSDKBridge.Instance.SendGameEventAsync("gameplayStop");
            public static void GameplayStop() => _ = GameplayStopAsync();

            public static Task HappytimeAsync() => GPSDKBridge.Instance.SendGameEventAsync("happytime");
            public static void Happytime() => _ = HappytimeAsync();
        }

        public static class Ad
        {
            public static Task RequestAdAsync(GPSDKAdPlacement placement, GPSDKAdCallbacks callbacks = null)
            {
                return GPSDKBridge.Instance.RequestAdAsync(placement, callbacks);
            }

            public static void RequestAd(
                GPSDKAdPlacement placement,
                Action onStarted = null,
                Action onFinished = null,
                Action<GPSDKAdError> onError = null)
            {
                _ = RequestAdAsync(placement, new GPSDKAdCallbacks
                {
                    OnStarted = onStarted,
                    OnFinished = onFinished,
                    OnError = onError
                });
            }

            public static Task<bool> HasAdblockAsync() => GPSDKBridge.Instance.HasAdblockAsync();
        }

        public static class Banner
        {
            public static Task RequestBannerAsync(string id, int width, int height, int x = 0, int y = 0)
            {
                return GPSDKBridge.Instance.RequestBannerAsync(id, width, height, x, y);
            }

            public static Task RequestBannerAsync(string id, GPSDKBannerSize size, int x = 0, int y = 0)
            {
                GPSDKBannerSizes.GetDimensions(size, out var width, out var height);
                return GPSDKBridge.Instance.RequestBannerAsync(id, width, height, x, y);
            }

            public static Task ClearBannerAsync(string id) => GPSDKBridge.Instance.ClearBannerAsync(id);

            public static Task ClearAllBannersAsync() => GPSDKBridge.Instance.ClearAllBannersAsync();
        }

        public static class User
        {
            public static bool IsUserAccountAvailable => GPSDKBridge.Instance.IsUserAccountAvailable;

            public static event Action<GPSDKUser> AuthChanged
            {
                add => GPSDKBridge.Instance.AuthChanged += value;
                remove => GPSDKBridge.Instance.AuthChanged -= value;
            }

            public static Task<GPSDKUser> GetUserAsync() => GPSDKBridge.Instance.GetUserAsync();

            public static Task<bool> ShowAuthPromptAsync() => GPSDKBridge.Instance.ShowAuthPromptAsync();

            public static Task<string> GetUserTokenAsync() => GPSDKBridge.Instance.GetUserTokenAsync();
        }

        public static class Achievements
        {
            public static Task<GPSDKAchievement> UnlockAsync(string id)
            {
                return GPSDKBridge.Instance.UnlockAchievementAsync(id);
            }

            public static Task<GPSDKAchievement> ProgressAsync(string id, double value)
            {
                return GPSDKBridge.Instance.ProgressAchievementAsync(id, value);
            }

            public static Task<GPSDKAchievement[]> ListAsync()
            {
                return GPSDKBridge.Instance.ListAchievementsAsync();
            }
        }

        public static class Data
        {
            public static Task<string> GetItemAsync(string key) => GPSDKBridge.Instance.GetDataItemAsync(key);

            public static Task SetItemAsync(string key, string value) => GPSDKBridge.Instance.SetDataItemAsync(key, value);

            public static Task RemoveItemAsync(string key) => GPSDKBridge.Instance.RemoveDataItemAsync(key);

            public static Task ClearAsync() => GPSDKBridge.Instance.ClearDataAsync();
        }

        public static class Leaderboard
        {
            public static Task<GPSDKLeaderboardSubmitResult> SubmitScoreAsync(string boardId, double score)
            {
                return GPSDKBridge.Instance.SubmitScoreAsync(boardId, score);
            }

            public static Task<GPSDKLeaderboardEntry[]> GetTopAsync(string boardId, int limit = 10)
            {
                return GPSDKBridge.Instance.GetLeaderboardTopAsync(boardId, limit);
            }

            public static Task<GPSDKLeaderboardEntry[]> GetAroundAsync(string boardId)
            {
                return GPSDKBridge.Instance.GetLeaderboardAroundAsync(boardId);
            }
        }
    }
}
