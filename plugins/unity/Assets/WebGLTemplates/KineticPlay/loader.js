/* global document, window, createUnityInstance */
(function () {
  var container = document.getElementById('unity-container');
  var canvas = document.getElementById('unity-canvas');
  var loading = document.getElementById('unity-loading');
  var progressBar = document.getElementById('unity-progress-bar');
  var errorBox = document.getElementById('unity-error');

  if (!container || !canvas || !loading || !progressBar || !errorBox) return;

  function showError(message) {
    loading.hidden = true;
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  var dataset = container.dataset;
  var buildUrl = 'Build';
  var loaderUrl = buildUrl + '/' + (dataset.loader || '');
  var config = {
    dataUrl: buildUrl + '/' + (dataset.data || ''),
    frameworkUrl: buildUrl + '/' + (dataset.framework || ''),
    streamingAssetsUrl: 'StreamingAssets',
    companyName: dataset.company || '',
    productName: dataset.product || '',
    productVersion: dataset.version || '',
  };

  if (dataset.worker) config.workerUrl = buildUrl + '/' + dataset.worker;
  if (dataset.code) config.codeUrl = buildUrl + '/' + dataset.code;
  if (dataset.memory) config.memoryUrl = buildUrl + '/' + dataset.memory;
  if (dataset.symbols) config.symbolsUrl = buildUrl + '/' + dataset.symbols;

  var script = document.createElement('script');
  script.src = loaderUrl;
  script.onload = function () {
    if (typeof createUnityInstance !== 'function') {
      showError('Unity WebGL loader failed to expose createUnityInstance.');
      return;
    }
    createUnityInstance(canvas, config, function (progress) {
      progressBar.style.width = Math.round(progress * 100) + '%';
    }).then(function (unityInstance) {
      window.unityInstance = unityInstance;
      loading.hidden = true;
      canvas.focus();
    }).catch(function (err) {
      showError(err && err.message ? err.message : String(err));
    });
  };
  script.onerror = function () {
    showError('Failed to load Unity WebGL build script.');
  };
  document.body.appendChild(script);
})();
