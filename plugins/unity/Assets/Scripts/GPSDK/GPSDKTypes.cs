using System;

namespace GP.SDK
{
    public enum GPSDKEnvironment
    {
        Disabled,
        Local,
        Portal
    }

    public enum GPSDKAdPlacement
    {
        Midgame,
        Rewarded
    }

    public enum GPSDKAdError
    {
        AdsDisabled,
        Unfilled,
        Adblock,
        AdCooldown,
        Other
    }

    public enum GPSDKBannerSize
    {
        MediumRectangle300x250,
        Leaderboard728x90,
        MobileBanner320x50,
        HalfPage300x600
    }

    public static class GPSDKBannerSizes
    {
        public static void GetDimensions(GPSDKBannerSize size, out int width, out int height)
        {
            switch (size)
            {
                case GPSDKBannerSize.MediumRectangle300x250:
                    width = 300;
                    height = 250;
                    return;
                case GPSDKBannerSize.Leaderboard728x90:
                    width = 728;
                    height = 90;
                    return;
                case GPSDKBannerSize.MobileBanner320x50:
                    width = 320;
                    height = 50;
                    return;
                case GPSDKBannerSize.HalfPage300x600:
                    width = 300;
                    height = 600;
                    return;
                default:
                    throw new ArgumentOutOfRangeException(nameof(size), size, "Unsupported banner size");
            }
        }

        public static bool IsSupported(int width, int height)
        {
            return (width == 300 && height == 250)
                || (width == 728 && height == 90)
                || (width == 320 && height == 50)
                || (width == 300 && height == 600);
        }
    }

    [Serializable]
    public class GPSDKSystemInfo
    {
        public string countryCode = "ZZ";
        public string locale = "en";
        public string device = "desktop";
        public string applicationType = "browser";
    }

    [Serializable]
    public class GPSDKSettings
    {
        public bool muteAudio;
    }

    [Serializable]
    public class GPSDKUser
    {
        public string id;
        public string username;
    }

    [Serializable]
    public class GPSDKAchievement
    {
        public string id;
        public string title;
        public string description;
        public int xp;
        public bool unlocked;
        public double progress;
        public double target;
        public string unlockedAt;
    }

    [Serializable]
    public class GPSDKLeaderboardEntry
    {
        public int rank;
        public string userId;
        public string username;
        public double score;
        public string createdAt;
    }

    public class GPSDKLeaderboardSubmitResult
    {
        public int Rank { get; set; }
        public double Score { get; set; }
        public string RawJson { get; set; }
    }

    public class GPSDKAdCallbacks
    {
        public Action OnStarted { get; set; }
        public Action OnFinished { get; set; }
        public Action<GPSDKAdError> OnError { get; set; }
    }

    public class GPSDKException : Exception
    {
        public GPSDKException(string message) : base(message)
        {
        }
    }

    internal static class GPSDKParsers
    {
        public static GPSDKEnvironment ParseEnvironment(string value)
        {
            switch (value)
            {
                case "portal":
                    return GPSDKEnvironment.Portal;
                case "local":
                    return GPSDKEnvironment.Local;
                default:
                    return GPSDKEnvironment.Disabled;
            }
        }

        public static GPSDKAdError ParseAdError(string value)
        {
            switch (value)
            {
                case "adsDisabled":
                    return GPSDKAdError.AdsDisabled;
                case "unfilled":
                    return GPSDKAdError.Unfilled;
                case "adblock":
                    return GPSDKAdError.Adblock;
                case "adCooldown":
                    return GPSDKAdError.AdCooldown;
                default:
                    return GPSDKAdError.Other;
            }
        }

        public static string PlacementToString(GPSDKAdPlacement placement)
        {
            return placement == GPSDKAdPlacement.Rewarded ? "rewarded" : "midgame";
        }
    }

    [Serializable]
    internal class VoidResponse
    {
        public string requestId;
        public bool ok;
        public string error;
    }

    [Serializable]
    internal class InitResponse
    {
        public string requestId;
        public bool ok;
        public string error;
        public string environment;
        public GPSDKSystemInfo systemInfo;
        public GPSDKSettings settings;
        public bool userAccountAvailable;
    }

    [Serializable]
    internal class BoolResponse
    {
        public string requestId;
        public bool ok;
        public bool value;
        public string error;
    }

    [Serializable]
    internal class StringResponse
    {
        public string requestId;
        public bool ok;
        public bool hasValue;
        public string value;
        public string error;
    }

    [Serializable]
    internal class UserResponse
    {
        public string requestId;
        public bool ok;
        public bool hasUser;
        public GPSDKUser user;
        public string error;
    }

    [Serializable]
    internal class AchievementResponse
    {
        public string requestId;
        public bool ok;
        public string error;
        public GPSDKAchievement achievement;
        public string rawJson;
    }

    [Serializable]
    internal class AchievementListResponse
    {
        public string requestId;
        public bool ok;
        public string error;
        public GPSDKAchievement[] items;
        public string rawJson;
    }

    [Serializable]
    internal class LeaderboardSubmitResponse
    {
        public string requestId;
        public bool ok;
        public string error;
        public int rank;
        public double score;
        public string rawJson;
    }

    [Serializable]
    internal class LeaderboardListResponse
    {
        public string requestId;
        public bool ok;
        public string error;
        public GPSDKLeaderboardEntry[] entries;
        public string rawJson;
    }

    [Serializable]
    internal class AdEventMessage
    {
        public string requestId;
        public string eventType;
        public string @event;
        public string error;
    }

    [Serializable]
    internal class AuthChangedMessage
    {
        public bool hasUser;
        public GPSDKUser user;
    }
}
