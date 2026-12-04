mergeInto(LibraryManager.library, {
  $GPSDK: {
    settingsUnsubscribe: null,
    authUnsubscribe: null,
    bannerSizes: {
      '300x250': true,
      '728x90': true,
      '320x50': true,
      '300x600': true
    },

    readStr: function (ptr) {
      if (!ptr) return '';
      return UTF8ToString(ptr);
    },

    allocStr: function (value) {
      if (value === null || value === undefined) return 0;
      var str = String(value);
      var len = lengthBytesUTF8(str) + 1;
      var buf = _malloc(len);
      if (!buf) return 0;
      stringToUTF8(str, buf, len);
      return buf;
    },

    getSdk: function () {
      if (typeof window !== 'undefined' && window.GPSDK) return window.GPSDK;
      if (typeof globalThis !== 'undefined' && globalThis.GPSDK) return globalThis.GPSDK;
      return null;
    },

    getHook: function (name) {
      if (typeof Module !== 'undefined' && Module && typeof Module[name] === 'function') {
        return Module[name];
      }
      return null;
    },

    send: function (goName, method, payload) {
      if (!goName || !method) return;
      var serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
      if (typeof SendMessage === 'function') {
        SendMessage(goName, method, serialized);
        return;
      }
      if (typeof Module !== 'undefined' && Module && typeof Module.SendMessage === 'function') {
        Module.SendMessage(goName, method, serialized);
      }
    },

    errorMessage: function (err) {
      if (err && typeof err === 'object' && typeof err.message === 'string' && err.message) {
        return err.message;
      }
      if (typeof err === 'string' && err) return err;
      return 'GPSDK operation failed';
    },

    sendVoid: function (goName, reqId, ok, error) {
      if (!reqId) return;
      GPSDK.send(goName, 'OnVoidResponse', {
        requestId: reqId,
        ok: Boolean(ok),
        error: error || ''
      });
    },

    runAsync: function (goName, reqId, method, buildSuccess, buildFailure, fn) {
      try {
        Promise.resolve(fn()).then(
          function (result) {
            if (!reqId) return;
            GPSDK.send(goName, method, buildSuccess(result));
          },
          function (err) {
            if (!reqId) return;
            GPSDK.send(goName, method, buildFailure(GPSDK.errorMessage(err)));
          }
        );
      } catch (err) {
        if (!reqId) return;
        GPSDK.send(goName, method, buildFailure(GPSDK.errorMessage(err)));
      }
    },

    runVoid: function (goName, reqId, fn) {
      GPSDK.runAsync(
        goName,
        reqId,
        'OnVoidResponse',
        function () {
          return { requestId: reqId, ok: true, error: '' };
        },
        function (msg) {
          return { requestId: reqId, ok: false, error: msg };
        },
        fn
      );
    },

    normalizeUser: function (user) {
      if (!user || typeof user !== 'object') {
        return { id: '', username: '' };
      }
      return {
        id: user.id !== undefined && user.id !== null ? String(user.id) : '',
        username: user.username !== undefined && user.username !== null ? String(user.username) : ''
      };
    },

    normalizeAchievement: function (item, fallbackId) {
      var obj = item && typeof item === 'object' ? item : {};
      return {
        id: obj.id !== undefined && obj.id !== null ? String(obj.id) : (fallbackId || ''),
        title: obj.title !== undefined && obj.title !== null ? String(obj.title) : '',
        description: obj.description !== undefined && obj.description !== null ? String(obj.description) : '',
        xp: typeof obj.xp === 'number' ? obj.xp : 0,
        unlocked: Boolean(obj.unlocked),
        progress: typeof obj.progress === 'number' ? obj.progress : 0,
        target: typeof obj.target === 'number' ? obj.target : 0,
        unlockedAt: obj.unlockedAt !== undefined && obj.unlockedAt !== null ? String(obj.unlockedAt) : ''
      };
    },

    normalizeLeaderboardEntry: function (entry, index) {
      var obj = entry && typeof entry === 'object' ? entry : {};
      var userObj = obj.user && typeof obj.user === 'object' ? obj.user : null;
      return {
        rank: typeof obj.rank === 'number' ? obj.rank : index + 1,
        userId: obj.userId !== undefined && obj.userId !== null
          ? String(obj.userId)
          : (userObj && userObj.id !== undefined && userObj.id !== null ? String(userObj.id) : ''),
        username: obj.username !== undefined && obj.username !== null
          ? String(obj.username)
          : (userObj && userObj.username !== undefined && userObj.username !== null ? String(userObj.username) : ''),
        score: typeof obj.score === 'number' ? obj.score : 0,
        createdAt: obj.createdAt !== undefined && obj.createdAt !== null ? String(obj.createdAt) : ''
      };
    }
  },

  // --- Core ---

  GPSDK_Init__deps: ['$GPSDK'],
  GPSDK_Init: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || typeof sdk.init !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnInitResponse', {
          requestId: reqId,
          ok: false,
          error: 'window.GPSDK is not available',
          environment: 'disabled',
          systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
          settings: { muteAudio: false },
          userAccountAvailable: false
        });
      }
      return;
    }

    GPSDK.runAsync(
      goName,
      reqId,
      'OnInitResponse',
      function () {
        var env = sdk.environment || 'disabled';
        var info = { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' };
        var settings = { muteAudio: false };
        var userAvailable = false;

        try {
          if (sdk.systemInfo) {
            info = {
              countryCode: String(sdk.systemInfo.countryCode || 'ZZ'),
              locale: String(sdk.systemInfo.locale || 'en'),
              device: String(sdk.systemInfo.device || 'desktop'),
              applicationType: String(sdk.systemInfo.applicationType || 'browser')
            };
          }
        } catch (e) {
          // Ignore if SDK stays disabled after init.
        }

        try {
          if (sdk.game && sdk.game.settings) {
            settings = { muteAudio: Boolean(sdk.game.settings.muteAudio) };
          }
        } catch (e) {
          // Ignore if game settings are unavailable.
        }

        try {
          if (sdk.user) {
            userAvailable = Boolean(sdk.user.isUserAccountAvailable);
          }
        } catch (e) {
          // Ignore if user module is unavailable.
        }

        return {
          requestId: reqId,
          ok: true,
          error: '',
          environment: String(env),
          systemInfo: info,
          settings: settings,
          userAccountAvailable: userAvailable
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          environment: String(sdk.environment || 'disabled'),
          systemInfo: { countryCode: 'ZZ', locale: 'en', device: 'desktop', applicationType: 'browser' },
          settings: { muteAudio: false },
          userAccountAvailable: false
        };
      },
      function () {
        return sdk.init();
      }
    );
  },

  GPSDK_IsAvailable__deps: ['$GPSDK'],
  GPSDK_IsAvailable: function () {
    try {
      var sdk = GPSDK.getSdk();
      return sdk && sdk.environment && sdk.environment !== 'disabled' ? 1 : 0;
    } catch (e) {
      return 0;
    }
  },

  GPSDK_GetEnvironment__deps: ['$GPSDK'],
  GPSDK_GetEnvironment: function () {
    try {
      var sdk = GPSDK.getSdk();
      return GPSDK.allocStr((sdk && sdk.environment) || 'disabled');
    } catch (e) {
      return GPSDK.allocStr('disabled');
    }
  },

  GPSDK_GetSystemInfo__deps: ['$GPSDK'],
  GPSDK_GetSystemInfo: function () {
    try {
      var sdk = GPSDK.getSdk();
      if (!sdk) return 0;
      var info = sdk.systemInfo;
      if (!info) return 0;
      return GPSDK.allocStr(JSON.stringify(info));
    } catch (e) {
      return 0;
    }
  },

  // --- Game ---

  GPSDK_Game_LoadingStart__deps: ['$GPSDK'],
  GPSDK_Game_LoadingStart: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.loadingStart !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.game.loadingStart is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () { return sdk.game.loadingStart(); });
  },

  GPSDK_Game_LoadingStop__deps: ['$GPSDK'],
  GPSDK_Game_LoadingStop: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.loadingStop !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.game.loadingStop is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () { return sdk.game.loadingStop(); });
  },

  GPSDK_Game_GameplayStart__deps: ['$GPSDK'],
  GPSDK_Game_GameplayStart: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.gameplayStart !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.game.gameplayStart is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () { return sdk.game.gameplayStart(); });
  },

  GPSDK_Game_GameplayStop__deps: ['$GPSDK'],
  GPSDK_Game_GameplayStop: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.gameplayStop !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.game.gameplayStop is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () { return sdk.game.gameplayStop(); });
  },

  GPSDK_Game_Happytime__deps: ['$GPSDK'],
  GPSDK_Game_Happytime: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.happytime !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.game.happytime is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () { return sdk.game.happytime(); });
  },

  GPSDK_Game_GetSettings__deps: ['$GPSDK'],
  GPSDK_Game_GetSettings: function () {
    try {
      var sdk = GPSDK.getSdk();
      if (!sdk || !sdk.game) return 0;
      var settings = sdk.game.settings;
      if (!settings) return 0;
      return GPSDK.allocStr(JSON.stringify({ muteAudio: Boolean(settings.muteAudio) }));
    } catch (e) {
      return 0;
    }
  },

  GPSDK_Game_AddSettingsChangeListener__deps: ['$GPSDK'],
  GPSDK_Game_AddSettingsChangeListener: function (goPtr) {
    var goName = GPSDK.readStr(goPtr);
    if (!goName) return 0;
    if (typeof GPSDK.settingsUnsubscribe === 'function') {
      try { GPSDK.settingsUnsubscribe(); } catch (e) { /* ignore */ }
      GPSDK.settingsUnsubscribe = null;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.game || typeof sdk.game.addSettingsChangeListener !== 'function') {
      return 0;
    }
    try {
      var unsub = sdk.game.addSettingsChangeListener(function (value) {
        GPSDK.send(goName, 'OnSettingsChanged', {
          muteAudio: Boolean(value && value.muteAudio)
        });
      });
      GPSDK.settingsUnsubscribe = typeof unsub === 'function' ? unsub : null;
      return 1;
    } catch (e) {
      return 0;
    }
  },

  GPSDK_Game_RemoveSettingsChangeListener__deps: ['$GPSDK'],
  GPSDK_Game_RemoveSettingsChangeListener: function () {
    if (typeof GPSDK.settingsUnsubscribe === 'function') {
      try { GPSDK.settingsUnsubscribe(); } catch (e) { /* ignore */ }
      GPSDK.settingsUnsubscribe = null;
    }
  },

  // --- Ad ---

  GPSDK_Ad_RequestAd__deps: ['$GPSDK'],
  GPSDK_Ad_RequestAd: function (placementPtr, goPtr, reqIdPtr) {
    var placement = GPSDK.readStr(placementPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();

    if (placement !== 'midgame' && placement !== 'rewarded') {
      GPSDK.send(goName, 'OnAdEvent', { requestId: reqId, event: 'error', error: 'other' });
      return;
    }
    if (!sdk || !sdk.ad || typeof sdk.ad.requestAd !== 'function') {
      GPSDK.send(goName, 'OnAdEvent', { requestId: reqId, event: 'error', error: 'other' });
      return;
    }

    var settled = false;
    var onStartedHook = GPSDK.getHook('onGPSDKAdStarted');
    var onFinishedHook = GPSDK.getHook('onGPSDKAdFinished');
    var onErrorHook = GPSDK.getHook('onGPSDKAdError');

    var callbacks = {
      adStarted: function () {
        if (onStartedHook) {
          try { onStartedHook(placement); } catch (e) { /* ignore */ }
        }
        GPSDK.send(goName, 'OnAdEvent', {
          requestId: reqId,
          event: 'started',
          error: ''
        });
      },
      adFinished: function () {
        if (settled) return;
        settled = true;
        if (onFinishedHook) {
          try { onFinishedHook(placement); } catch (e) { /* ignore */ }
        }
        GPSDK.send(goName, 'OnAdEvent', {
          requestId: reqId,
          event: 'finished',
          error: ''
        });
      },
      adError: function (code) {
        if (settled) return;
        settled = true;
        var resolvedCode = code ? String(code) : 'other';
        if (onErrorHook) {
          try { onErrorHook(resolvedCode, placement); } catch (e) { /* ignore */ }
        }
        GPSDK.send(goName, 'OnAdEvent', {
          requestId: reqId,
          event: 'error',
          error: resolvedCode
        });
      }
    };

    try {
      Promise.resolve(sdk.ad.requestAd(placement, callbacks)).then(
        function () {
          // Wait for adFinished/adError callback if provider invokes them; if neither fired, finalize cleanly.
          if (!settled) {
            callbacks.adFinished();
          }
        },
        function () {
          if (!settled) {
            callbacks.adError('other');
          }
        }
      );
    } catch (e) {
      if (!settled) {
        callbacks.adError('other');
      }
    }
  },

  GPSDK_Ad_HasAdblock__deps: ['$GPSDK'],
  GPSDK_Ad_HasAdblock: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.ad || typeof sdk.ad.hasAdblock !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnBoolResponse', {
          requestId: reqId,
          ok: false,
          value: false,
          error: 'GPSDK.ad.hasAdblock is not available'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnBoolResponse',
      function (detected) {
        return { requestId: reqId, ok: true, value: Boolean(detected), error: '' };
      },
      function (msg) {
        return { requestId: reqId, ok: false, value: false, error: msg };
      },
      function () {
        return sdk.ad.hasAdblock();
      }
    );
  },

  // --- Banner ---

  GPSDK_Banner_RequestBanner__deps: ['$GPSDK'],
  GPSDK_Banner_RequestBanner: function (idPtr, width, height, x, y, goPtr, reqIdPtr) {
    var id = GPSDK.readStr(idPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sizeKey = String(width) + 'x' + String(height);

    if (!id) {
      GPSDK.sendVoid(goName, reqId, false, 'Banner id is required');
      return;
    }
    if (!GPSDK.bannerSizes[sizeKey]) {
      GPSDK.sendVoid(goName, reqId, false, 'Unsupported banner size: ' + sizeKey);
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.banner || typeof sdk.banner.requestBanner !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.banner.requestBanner is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.banner.requestBanner({
        id: id,
        width: width,
        height: height,
        x: x,
        y: y
      });
    });
  },

  GPSDK_Banner_ClearBanner__deps: ['$GPSDK'],
  GPSDK_Banner_ClearBanner: function (idPtr, goPtr, reqIdPtr) {
    var id = GPSDK.readStr(idPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!id) {
      GPSDK.sendVoid(goName, reqId, false, 'Banner id is required');
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.banner || typeof sdk.banner.clearBanner !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.banner.clearBanner is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.banner.clearBanner(id);
    });
  },

  GPSDK_Banner_ClearAllBanners__deps: ['$GPSDK'],
  GPSDK_Banner_ClearAllBanners: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.banner || typeof sdk.banner.clearAllBanners !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.banner.clearAllBanners is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.banner.clearAllBanners();
    });
  },

  // --- User ---

  GPSDK_User_IsAvailable__deps: ['$GPSDK'],
  GPSDK_User_IsAvailable: function () {
    try {
      var sdk = GPSDK.getSdk();
      return sdk && sdk.user && sdk.user.isUserAccountAvailable ? 1 : 0;
    } catch (e) {
      return 0;
    }
  },

  GPSDK_User_GetUser__deps: ['$GPSDK'],
  GPSDK_User_GetUser: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.user || typeof sdk.user.getUser !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnUserResponse', {
          requestId: reqId,
          ok: false,
          hasUser: false,
          user: { id: '', username: '' },
          error: 'GPSDK.user.getUser is not available'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnUserResponse',
      function (user) {
        return {
          requestId: reqId,
          ok: true,
          hasUser: Boolean(user),
          user: GPSDK.normalizeUser(user),
          error: ''
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          hasUser: false,
          user: { id: '', username: '' },
          error: msg
        };
      },
      function () {
        return sdk.user.getUser();
      }
    );
  },

  GPSDK_User_ShowAuthPrompt__deps: ['$GPSDK'],
  GPSDK_User_ShowAuthPrompt: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.user || typeof sdk.user.showAuthPrompt !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnBoolResponse', {
          requestId: reqId,
          ok: false,
          value: false,
          error: 'GPSDK.user.showAuthPrompt is not available'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnBoolResponse',
      function (opened) {
        return { requestId: reqId, ok: true, value: Boolean(opened), error: '' };
      },
      function (msg) {
        return { requestId: reqId, ok: false, value: false, error: msg };
      },
      function () {
        return sdk.user.showAuthPrompt();
      }
    );
  },

  GPSDK_User_GetUserToken__deps: ['$GPSDK'],
  GPSDK_User_GetUserToken: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.user || typeof sdk.user.getUserToken !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnStringResponse', {
          requestId: reqId,
          ok: false,
          hasValue: false,
          value: '',
          error: 'GPSDK.user.getUserToken is not available'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnStringResponse',
      function (token) {
        var hasValue = token !== null && token !== undefined;
        return {
          requestId: reqId,
          ok: true,
          hasValue: hasValue,
          value: hasValue ? String(token) : '',
          error: ''
        };
      },
      function (msg) {
        return { requestId: reqId, ok: false, hasValue: false, value: '', error: msg };
      },
      function () {
        return sdk.user.getUserToken();
      }
    );
  },

  GPSDK_User_AddAuthListener__deps: ['$GPSDK'],
  GPSDK_User_AddAuthListener: function (goPtr) {
    var goName = GPSDK.readStr(goPtr);
    if (!goName) return 0;
    if (typeof GPSDK.authUnsubscribe === 'function') {
      try { GPSDK.authUnsubscribe(); } catch (e) { /* ignore */ }
      GPSDK.authUnsubscribe = null;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.user || typeof sdk.user.addAuthListener !== 'function') {
      return 0;
    }
    try {
      var unsub = sdk.user.addAuthListener(function (user) {
        GPSDK.send(goName, 'OnAuthChanged', {
          hasUser: Boolean(user),
          user: GPSDK.normalizeUser(user)
        });
      });
      GPSDK.authUnsubscribe = typeof unsub === 'function' ? unsub : null;
      return 1;
    } catch (e) {
      return 0;
    }
  },

  GPSDK_User_RemoveAuthListener__deps: ['$GPSDK'],
  GPSDK_User_RemoveAuthListener: function () {
    if (typeof GPSDK.authUnsubscribe === 'function') {
      try { GPSDK.authUnsubscribe(); } catch (e) { /* ignore */ }
      GPSDK.authUnsubscribe = null;
    }
  },

  // --- Achievements ---

  GPSDK_Achievements_Unlock__deps: ['$GPSDK'],
  GPSDK_Achievements_Unlock: function (idPtr, goPtr, reqIdPtr) {
    var id = GPSDK.readStr(idPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!id) {
      if (reqId) {
        GPSDK.send(goName, 'OnAchievementResponse', {
          requestId: reqId,
          ok: false,
          error: 'Achievement id is required',
          achievement: GPSDK.normalizeAchievement(null, ''),
          rawJson: ''
        });
      }
      return;
    }
    if (!sdk || !sdk.achievements || typeof sdk.achievements.unlock !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnAchievementResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.achievements.unlock is not available',
          achievement: GPSDK.normalizeAchievement(null, id),
          rawJson: ''
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnAchievementResponse',
      function (res) {
        var normalized = GPSDK.normalizeAchievement(res, id);
        if (res === undefined || res === null) normalized.unlocked = true;
        return {
          requestId: reqId,
          ok: true,
          error: '',
          achievement: normalized,
          rawJson: res !== undefined ? JSON.stringify(res) : ''
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          achievement: GPSDK.normalizeAchievement(null, id),
          rawJson: ''
        };
      },
      function () {
        return sdk.achievements.unlock(id);
      }
    );
  },

  GPSDK_Achievements_Progress__deps: ['$GPSDK'],
  GPSDK_Achievements_Progress: function (idPtr, value, goPtr, reqIdPtr) {
    var id = GPSDK.readStr(idPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!id) {
      if (reqId) {
        GPSDK.send(goName, 'OnAchievementResponse', {
          requestId: reqId,
          ok: false,
          error: 'Achievement id is required',
          achievement: GPSDK.normalizeAchievement(null, ''),
          rawJson: ''
        });
      }
      return;
    }
    if (!sdk || !sdk.achievements || typeof sdk.achievements.progress !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnAchievementResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.achievements.progress is not available',
          achievement: GPSDK.normalizeAchievement(null, id),
          rawJson: ''
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnAchievementResponse',
      function (res) {
        var normalized = GPSDK.normalizeAchievement(res, id);
        if (res === undefined || res === null) normalized.progress = value;
        return {
          requestId: reqId,
          ok: true,
          error: '',
          achievement: normalized,
          rawJson: res !== undefined ? JSON.stringify(res) : ''
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          achievement: GPSDK.normalizeAchievement(null, id),
          rawJson: ''
        };
      },
      function () {
        return sdk.achievements.progress(id, value);
      }
    );
  },

  GPSDK_Achievements_List__deps: ['$GPSDK'],
  GPSDK_Achievements_List: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.achievements || typeof sdk.achievements.list !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnAchievementListResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.achievements.list is not available',
          items: [],
          rawJson: '[]'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnAchievementListResponse',
      function (res) {
        var list = Array.isArray(res)
          ? res
          : (res && (res.items || res.achievements)) || [];
        var items = [];
        for (var i = 0; i < list.length; i++) {
          items.push(GPSDK.normalizeAchievement(list[i], ''));
        }
        return {
          requestId: reqId,
          ok: true,
          error: '',
          items: items,
          rawJson: res !== undefined ? JSON.stringify(res) : '[]'
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          items: [],
          rawJson: '[]'
        };
      },
      function () {
        return sdk.achievements.list();
      }
    );
  },

  // --- Data (cloud / guest storage) ---

  GPSDK_Data_GetItem__deps: ['$GPSDK'],
  GPSDK_Data_GetItem: function (keyPtr, goPtr, reqIdPtr) {
    var key = GPSDK.readStr(keyPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!key) {
      if (reqId) {
        GPSDK.send(goName, 'OnStringResponse', {
          requestId: reqId,
          ok: false,
          hasValue: false,
          value: '',
          error: 'Data key is required'
        });
      }
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.data || typeof sdk.data.getItem !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnStringResponse', {
          requestId: reqId,
          ok: false,
          hasValue: false,
          value: '',
          error: 'GPSDK.data.getItem is not available'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnStringResponse',
      function (val) {
        var hasValue = val !== null && val !== undefined;
        var out = '';
        if (hasValue) {
          out = typeof val === 'string' ? val : JSON.stringify(val);
        }
        return { requestId: reqId, ok: true, hasValue: hasValue, value: out, error: '' };
      },
      function (msg) {
        return { requestId: reqId, ok: false, hasValue: false, value: '', error: msg };
      },
      function () {
        return sdk.data.getItem(key);
      }
    );
  },

  GPSDK_Data_SetItem__deps: ['$GPSDK'],
  GPSDK_Data_SetItem: function (keyPtr, valuePtr, goPtr, reqIdPtr) {
    var key = GPSDK.readStr(keyPtr);
    var value = GPSDK.readStr(valuePtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!key) {
      GPSDK.sendVoid(goName, reqId, false, 'Data key is required');
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.data || typeof sdk.data.setItem !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.data.setItem is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.data.setItem(key, value);
    });
  },

  GPSDK_Data_RemoveItem__deps: ['$GPSDK'],
  GPSDK_Data_RemoveItem: function (keyPtr, goPtr, reqIdPtr) {
    var key = GPSDK.readStr(keyPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!key) {
      GPSDK.sendVoid(goName, reqId, false, 'Data key is required');
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.data || typeof sdk.data.removeItem !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.data.removeItem is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.data.removeItem(key);
    });
  },

  GPSDK_Data_Clear__deps: ['$GPSDK'],
  GPSDK_Data_Clear: function (goPtr, reqIdPtr) {
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.data || typeof sdk.data.clear !== 'function') {
      GPSDK.sendVoid(goName, reqId, false, 'GPSDK.data.clear is not available');
      return;
    }
    GPSDK.runVoid(goName, reqId, function () {
      return sdk.data.clear();
    });
  },

  // --- Leaderboard ---

  GPSDK_Leaderboard_SubmitScore__deps: ['$GPSDK'],
  GPSDK_Leaderboard_SubmitScore: function (boardIdPtr, score, goPtr, reqIdPtr) {
    var boardId = GPSDK.readStr(boardIdPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!boardId) {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardSubmitResponse', {
          requestId: reqId,
          ok: false,
          error: 'Leaderboard boardId is required',
          rank: 0,
          score: score,
          rawJson: ''
        });
      }
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.leaderboard || typeof sdk.leaderboard.submitScore !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardSubmitResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.leaderboard.submitScore is not available',
          rank: 0,
          score: score,
          rawJson: ''
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnLeaderboardSubmitResponse',
      function (res) {
        return {
          requestId: reqId,
          ok: true,
          error: '',
          rank: res && typeof res.rank === 'number' ? res.rank : 0,
          score: res && typeof res.score === 'number' ? res.score : score,
          rawJson: res !== undefined ? JSON.stringify(res) : ''
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          rank: 0,
          score: score,
          rawJson: ''
        };
      },
      function () {
        return sdk.leaderboard.submitScore(boardId, score);
      }
    );
  },

  GPSDK_Leaderboard_GetTop__deps: ['$GPSDK'],
  GPSDK_Leaderboard_GetTop: function (boardIdPtr, limit, goPtr, reqIdPtr) {
    var boardId = GPSDK.readStr(boardIdPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!boardId) {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardListResponse', {
          requestId: reqId,
          ok: false,
          error: 'Leaderboard boardId is required',
          entries: [],
          rawJson: '[]'
        });
      }
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.leaderboard || typeof sdk.leaderboard.getTop !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardListResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.leaderboard.getTop is not available',
          entries: [],
          rawJson: '[]'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnLeaderboardListResponse',
      function (res) {
        var list = Array.isArray(res)
          ? res
          : (res && (res.entries || res.scores || res.items)) || [];
        var entries = [];
        for (var i = 0; i < list.length; i++) {
          entries.push(GPSDK.normalizeLeaderboardEntry(list[i], i));
        }
        return {
          requestId: reqId,
          ok: true,
          error: '',
          entries: entries,
          rawJson: res !== undefined ? JSON.stringify(res) : '[]'
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          entries: [],
          rawJson: '[]'
        };
      },
      function () {
        return limit > 0
          ? sdk.leaderboard.getTop(boardId, { limit: limit })
          : sdk.leaderboard.getTop(boardId);
      }
    );
  },

  GPSDK_Leaderboard_GetAround__deps: ['$GPSDK'],
  GPSDK_Leaderboard_GetAround: function (boardIdPtr, goPtr, reqIdPtr) {
    var boardId = GPSDK.readStr(boardIdPtr);
    var goName = GPSDK.readStr(goPtr);
    var reqId = GPSDK.readStr(reqIdPtr);
    if (!boardId) {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardListResponse', {
          requestId: reqId,
          ok: false,
          error: 'Leaderboard boardId is required',
          entries: [],
          rawJson: '[]'
        });
      }
      return;
    }
    var sdk = GPSDK.getSdk();
    if (!sdk || !sdk.leaderboard || typeof sdk.leaderboard.getAround !== 'function') {
      if (reqId) {
        GPSDK.send(goName, 'OnLeaderboardListResponse', {
          requestId: reqId,
          ok: false,
          error: 'GPSDK.leaderboard.getAround is not available',
          entries: [],
          rawJson: '[]'
        });
      }
      return;
    }
    GPSDK.runAsync(
      goName,
      reqId,
      'OnLeaderboardListResponse',
      function (res) {
        var list = Array.isArray(res)
          ? res
          : (res && (res.entries || res.scores || res.items)) || [];
        var entries = [];
        for (var i = 0; i < list.length; i++) {
          entries.push(GPSDK.normalizeLeaderboardEntry(list[i], i));
        }
        return {
          requestId: reqId,
          ok: true,
          error: '',
          entries: entries,
          rawJson: res !== undefined ? JSON.stringify(res) : '[]'
        };
      },
      function (msg) {
        return {
          requestId: reqId,
          ok: false,
          error: msg,
          entries: [],
          rawJson: '[]'
        };
      },
      function () {
        return sdk.leaderboard.getAround(boardId);
      }
    );
  }
});
