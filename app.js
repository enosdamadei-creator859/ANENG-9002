let audioCtx = null;
function beep(freq = 2200, dur = 0.15) {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.35, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  } catch (e) {}
}

let voices = [];
function loadVoices() {
  voices = speechSynthesis.getVoices().filter(v => v.lang.toLowerCase().includes('it'));
  const sel = document.getElementById('selVoice');
  sel.innerHTML = '';
  voices.forEach((v, i) => {
    const opt = document.createElement('option');
    opt.value = i; opt.text = v.name;
    sel.appendChild(opt);
  });
}
speechSynthesis.onvoiceschanged = loadVoices;
loadVoices();

let isSpeaking = false;
let lastSpokenText = "";
let pauseTimer = null;

function speak(text, priority = false) {
  if (!text) return;
  if (priority) {
    speechSynthesis.cancel();
    clearTimeout(pauseTimer);
    isSpeaking = false;
  }
  if (isSpeaking) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'it-IT';
  const vIdx = document.getElementById('selVoice').value;
  if (voices[vIdx]) u.voice = voices[vIdx];
  u.rate = parseFloat(document.getElementById('rngRate').value);
  isSpeaking = true;
  u.onend = () => {
    const delay = parseInt(document.getElementById('selPause').value, 10);
    pauseTimer = setTimeout(() => { isSpeaking = false; }, delay);
  };
  u.onerror = () => { isSpeaking = false; };
  speechSynthesis.speak(u);
}

function testVoice() { speak("Prova voce multimetro parlante attiva.", true); }

const XOR_KEY = [0x41, 0x21, 0x73, 0x55, 0xA2, 0xC1, 0x32, 0x71, 0x66, 0xAA, 0x3B];
function rev4(n) { return ((n & 1) << 3) | ((n & 2) << 1) | ((n & 4) >> 1) | ((n & 8) >> 3); }

const DIGITS = {
  0x00: '', 0x7D: '0', 0x05: '1', 0x5B: '2', 0x1F: '3', 0x27: '4',
  0x3E: '5', 0x7E: '6', 0x15: '7', 0x7F: '8', 0x3F: '9', 0x68: 'L', 0x72: 'E', 0x48: 'r'
};

let bleDevice = null, bleChar = null;
let isPaused = false;
let lastRangeSig = "";
let skipNextPacket = false;
let lastAmpGroup = "NONE";
let lastDiodeBeep = 0;

let stats = { min: Infinity, max: -Infinity, sum: 0, count: 0 };
let latestDisplay = { valStr: "----", unit: "", spoken: "", numVal: NaN, mode: "", desc: "" };

window.onNewMeasurement = null; // Aggancio futuro per modulo grafico.js

async function startBLE() {
  try {
    beep(1800, 0.1);
    if ('wakeLock' in navigator) { navigator.wakeLock.request('screen').catch(()=>{}); }
    bleDevice = await navigator.bluetooth.requestDevice({
      filters: [{ name: 'Bluetooth DMM' }],
      optionalServices: [0xfff0]
    });
    bleDevice.addEventListener('gattserverdisconnected', onDisconnected);
    await connectGATT();
    document.getElementById('connectOverlay').style.display = 'none';
    speak("Multimetro collegato.", true);
  } catch (e) {
    speak("Connessione annullata. Tocca lo schermo per riprovare.", true);
  }
}

async function connectGATT() {
  if (!bleDevice) return;
  const server = await bleDevice.gatt.connect();
  const service = await server.getPrimaryService(0xfff0);
  bleChar = await service.getCharacteristic(0xfff4);
  await bleChar.startNotifications();
  bleChar.addEventListener('characteristicvaluechanged', handleData);
}

function onDisconnected() {
  document.getElementById('modeBadge').innerText = "RICONNESSIONE...";
  speak("Multimetro scollegato.", true);
  const retry = setInterval(async () => {
    try {
      await connectGATT();
      clearInterval(retry);
      speak("Multimetro ricollegato.", true);
    } catch (e) {}
  }, 2000);
}

function handleData(event) {
  if (isPaused) return;
  const raw = new Uint8Array(event.target.value.buffer);
  if (raw.length < 11) return;

  let nibbles = [];
  for (let i = 0; i < 11; i++) {
    let b = raw[i] ^ XOR_KEY[i];
    nibbles.push(rev4((b >> 4) & 0x0F));
    nibbles.push(rev4(b & 0x0F));
  }
  let d = new Uint8Array(11);
  for (let i = 0; i < 10; i++) {
    d[i] = (nibbles[i * 2 + 1] << 4) | nibbles[i * 2 + 2];
  }
  d[10] = (nibbles[21] << 4) | nibbles[0];

  const neg = (d[3] & 0x08) !== 0;
  const d1 = DIGITS[d[4] & 0x77] ?? '';
  const dp1 = (d[5] & 0x08) ? '.' : '';
  const d2 = DIGITS[d[5] & 0x77] ?? '';
  const dp2 = (d[6] & 0x08) ? '.' : '';
  const d3 = DIGITS[d[6] & 0x77] ?? '';
  const dp3 = (d[7] & 0x08) ? '.' : '';
  const d4 = DIGITS[d[7] & 0x77] ?? '';

  let valStr = (neg ? '-' : '') + d1 + dp1 + d2 + dp2 + d3 + dp3 + d4;
  if (valStr.includes('L')) valStr = "OL";

  const isAuto = (d[1] & 0x10) !== 0;
  const isDC   = (d[1] & 0x08) !== 0;
  const isAC   = (d[1] & 0x04) !== 0;
  const isDiode= (d[8] & 0x08) !== 0;
  const isCont = (d[8] & 0x04) !== 0;
  const isNano = (d[8] & 0x02) !== 0;
  const isMicro= (d[9] & 0x80) !== 0;
  const isMilli= (d[9] & 0x40) !== 0;
  const isKilo = (d[9] & 0x20) !== 0;
  const isMega = (d[9] & 0x10) !== 0;
  const isVolt = (d[10] & 0x80) !== 0;
  const isAmp  = (d[10] & 0x40) !== 0;
  const isOhm  = (d[10] & 0x20) !== 0;
  const isFarad= (d[10] & 0x10) !== 0;
  const isHz   = (d[10] & 0x08) !== 0;
  const isDuty = (d[10] & 0x04) !== 0;
  const isTempC= (d[10] & 0x02) !== 0;
  const isTempF= (d[10] & 0x01) !== 0;

  const dpMask = (dp1?'1':'0') + (dp2?'1':'0') + (dp3?'1':'0');
  const rangeSig = `${isAuto}${isDC}${isAC}${isDiode}${isCont}${isNano}${isMicro}${isMilli}${isKilo}${isMega}${isVolt}${isAmp}${isOhm}${isFarad}${isHz}${isDuty}${isTempC}${isTempF}_${dpMask}`;
  if (lastRangeSig !== "" && rangeSig !== lastRangeSig && !skipNextPacket) {
    lastRangeSig = rangeSig;
    skipNextPacket = true;
    return;
  }
  lastRangeSig = rangeSig;
  skipNextPacket = false;

  let unit = "", desc = "", cellId = "", ampGroup = "NONE";
  let mode = isAuto ? "AUTO" : (isDC ? "DC" : (isAC ? "AC" : "MISURA"));

  if (isVolt) {
    unit = (isMilli ? "m" : "") + "V";
    desc = "TENSIONE " + (isDC ? "CONTINUA" : (isAC ? "ALTERNATA" : ""));
    if (isAuto) cellId = "c-AUTO";
    else cellId = isMilli ? (isAC ? "c-mVAC" : "c-mVDC") : (isAC ? "c-VAC" : "c-VDC");
  } else if (isOhm) {
    unit = (isMega ? "M" : (isKilo ? "k" : "")) + "Ω";
    desc = isCont ? "CONTINUITÀ" : "RESISTENZA";
    cellId = isAuto ? "c-AUTO" : (isCont ? "c-DIODE" : "c-OHM");
  } else if (isDiode) {
    unit = "V"; desc = "PROVA DIODI"; cellId = "c-DIODE"; mode = "DIODO";
  } else if (isFarad) {
    unit = (isMicro ? "µ" : (isNano ? "n" : (isMilli ? "m" : ""))) + "F";
    desc = "CAPACITÀ"; cellId = "c-CAP"; mode = "CAP";
  } else if (isHz) {
    unit = (isMega ? "M" : (isKilo ? "k" : "")) + "Hz";
    desc = "FREQUENZA"; cellId = "c-HZ"; mode = "Hz";
  } else if (isDuty) {
    unit = "%"; desc = "DUTY CYCLE"; cellId = "c-DUTY"; mode = "DUTY";
  } else if (isTempC || isTempF) {
    unit = isTempC ? "°C" : "°F";
    desc = "TEMPERATURA"; cellId = isTempC ? "c-C" : "c-F"; mode = "TEMP";
  } else if (isAmp) {
    if (isMicro) { unit = "µA"; cellId = isAC ? "c-uAAC" : "c-uADC"; ampGroup = "mA"; }
    else if (isMilli) { unit = "mA"; cellId = isAC ? "c-mAAC" : "c-mADC"; ampGroup = "mA"; }
    else { unit = "A"; cellId = isAC ? "c-AAC" : "c-ADC"; ampGroup = "A"; }
    desc = "CORRENTE " + (isDC ? "CONTINUA" : "ALTERNATA");
  }

  if (latestDisplay.unit && unit && latestDisplay.unit !== unit) {
    resetStats(true);
  }

  const banner = document.getElementById('alertBanner');
  if (ampGroup !== lastAmpGroup) {
    let msg = "";
    if (ampGroup === "A") msg = "ATTENZIONE: SPOSTA IL PUNTALE ROSSO NELLA BOCCOLA 10 AMPERE";
    else if (ampGroup === "mA") msg = "ATTENZIONE: SPOSTA IL PUNTALE ROSSO NELLA BOCCOLA MILLIAMPERE";
    else if (lastAmpGroup !== "NONE" && ampGroup === "NONE") msg = "ATTENZIONE: RIMUOVI IL PUNTALE DALLE BOCCOLE AMPEROMETRICHE";

    if (msg) {
      banner.innerText = msg;
      banner.style.display = "block";
      banner.onclick = () => { banner.style.display = "none"; };
      clearTimeout(banner._t);
      banner._t = setTimeout(() => { banner.style.display = "none"; }, 8000);
      beep(ampGroup === "NONE" ? 1200 : 900, 0.3);
      speak(msg, true);
    }
    lastAmpGroup = ampGroup;
  }

  const numVal = parseFloat(valStr);
  if (isDiode && !isNaN(numVal) && numVal > 0.04 && numVal < 0.85) {
    if (Date.now() - lastDiodeBeep > 1200) {
      beep(2400, 0.15);
      lastDiodeBeep = Date.now();
    }
  }

  document.querySelectorAll('.cell').forEach(c => c.classList.remove('active'));
  if (cellId && document.getElementById(cellId)) document.getElementById(cellId).classList.add('active');

  document.getElementById('modeBadge').innerText = mode;
  document.getElementById('descText').innerText = desc;
  document.getElementById('mainVal').innerText = valStr;
  document.getElementById('mainUnit').innerText = unit;

  const rawCounts = Math.min(6000, Math.abs(Math.round((numVal || 0) * (dp1 ? 1000 : (dp2 ? 100 : (dp3 ? 10 : 1))))));
  document.getElementById('barFill').style.width = ((rawCounts / 6000) * 100) + "%";

  if (!isNaN(numVal)) {
    if (numVal < stats.min) stats.min = numVal;
    if (numVal > stats.max) stats.max = numVal;
    stats.sum += numVal; stats.count++;
    document.getElementById('stMin').innerText = stats.min.toFixed(2);
    document.getElementById('stMax').innerText = stats.max.toFixed(2);
    document.getElementById('stAvg').innerText = (stats.sum / stats.count).toFixed(2);
    if (typeof window.onNewMeasurement === 'function') {
      window.onNewMeasurement(numVal, valStr, unit, desc);
    }
  }

  const spoken = formatSpoken(valStr, unit, isDiode);
  latestDisplay = { valStr, unit, spoken, numVal, mode, desc };
