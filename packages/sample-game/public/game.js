/* global document, window */
const status = document.querySelector('[role=status]');
const scoreOutput = document.querySelector('#score');
const start = document.querySelector('#start');
const stop = document.querySelector('#stop');
const reward = document.querySelector('#reward');
const target = document.querySelector('#target');
const sdk = window.GPSDK;

let score = 0;
let playing = false;

function updateScore(value) {
  score = value;
  scoreOutput.value = String(score);
}

function showError(error) {
  status.textContent = error instanceof Error ? error.message : String(error);
}

async function load() {
  if (!sdk) throw new Error('The game SDK failed to load');
  await sdk.init();
  await sdk.game.loadingStart();
  await sdk.game.loadingStop();
  start.disabled = false;
  reward.disabled = false;
  status.textContent = sdk.environment === 'portal' ? 'Connected to portal' : 'Connected in local mode';
}

start.addEventListener('click', async () => {
  start.disabled = true;
  try {
    await sdk.game.gameplayStart();
    playing = true;
    updateScore(0);
    target.hidden = false;
    stop.disabled = false;
    status.textContent = 'Playing';
  } catch (error) {
    start.disabled = false;
    showError(error);
  }
});

stop.addEventListener('click', () => {
  playing = false;
  target.hidden = true;
  start.disabled = false;
  stop.disabled = true;
  status.textContent = 'Game stopped';
  void sdk.game.gameplayStop().catch(showError);
});

target.addEventListener('click', () => {
  updateScore(score + 1);
  target.style.left = `${8 + Math.random() * 67}%`;
  target.style.top = `${8 + Math.random() * 62}%`;
  if (score === 5) void sdk.game.happytime().catch(showError);
});

reward.addEventListener('click', async () => {
  reward.disabled = true;
  function resume(text) {
    target.hidden = !playing;
    status.textContent = text;
  }
  try {
    await sdk.ad.requestAd('rewarded', {
      adStarted() {
        target.hidden = true;
        status.textContent = 'Ad playing';
      },
      adFinished() {
        updateScore(score + 5);
        resume('Reward earned');
      },
      adError(code) {
        resume(`Ad unavailable (${code})`);
      },
    });
  } catch (error) {
    target.hidden = !playing;
    showError(error);
  } finally {
    reward.disabled = false;
  }
});

void load().catch(showError);
