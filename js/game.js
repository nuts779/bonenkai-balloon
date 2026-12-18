// 画面の動きと入力。ルールの計算は rules.js、保存した問題と設定の読み書きは store.js に任せる。
// 問題文などの文字は必ず textContent で入れる（HTML として解釈させない）。
//
// 1問の流れ:
//   問題の枠が上から降りる → 数字を押して「GO」（2チームのときは A → B の順に入れる）
//   → 枠が上へ移り、下に 0〜100% の棒が出る → 正解の棒がじわじわ伸びて正解で止まる → 「誤差」が出る
//   → 鳥が飛び回って気球の風船を1個ずつ割る（ぴったりなら増える）
//   → 「画面をクリックして次の問題へ」
(function () {
  'use strict';

  var STAGE_W = 1280;
  var STAGE_H = 720;
  var RESULT_GUARD_MS = 1000;
  var HUES = [2, 28, 48, 130, 198, 268, 322];
  var BUNCH_Y = -232;        // 風船の並びの中心（かごの上からの高さ）
  var TITLE_COLORS = ['#ff5fb0', '#ff9a2e', '#4ccb3a', '#8a5cf0', '#2aa8f0', '#f2b800'];
  var ROW_GAP = 50;          // 段と段の間
  var BIRD_HOME_X = 900;     // 鳥が待っている場所（画面の外）
  // チームの数ごとの置き方: 気球の横の位置・風船が広がる幅（気球の中の座標）・気球の縮め方
  var TEAM_LAYOUT = {
    1: { x: [640], bunchW: 860, scale: 1 },
    2: { x: [325, 955], bunchW: 700, scale: 0.72 }
  };

  var Rules = window.QuizRules;
  var Store = window.QuizStore;
  var S = window.QUIZ_SETTINGS || {};
  var slot = Store.currentSlot();    // いま選んでいる設定（1 か 2）
  var saved = Store.load();          // その設定に保存した問題と設定（無ければ空）
  var O = saved.options;

  function positiveInt(value, fallback, max) {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return fallback;
    return Math.min(value, max);
  }

  function teamNamesFrom(value) {
    var cleaned = Store.cleanOptions({ teamNames: value }).teamNames;
    return cleaned || ['Aチーム', 'Bチーム'];
  }

  var settings = {
    title: typeof S.title === 'string' && S.title ? S.title : '割合当てクイズ',
    subtitle: typeof S.subtitle === 'string' ? S.subtitle : '',
    // 上限を付ける（大きすぎる数を書くと、風船を作りすぎて画面が固まるため）
    questionsPerGame: O.questionsPerGame || positiveInt(S.questionsPerGame, 5, 50),
    shuffle: typeof O.shuffle === 'boolean' ? O.shuffle : S.shuffle !== false,
    teams: O.teams || (S.teams === 1 ? 1 : 2),
    teamNames: O.teamNames || teamNamesFrom(S.teamNames),
    startMin: positiveInt(S.startMin, 10, 300),
    startMax: positiveInt(S.startMax, 100, 300),
    startStep: positiveInt(S.startStep, 10, 300),
    // ぴったりのときに増える数。0 なら増えない（書いていない・おかしな値のときも 0）
    perfectBonus: typeof S.perfectBonus === 'number' && Number.isInteger(S.perfectBonus) && S.perfectBonus > 0
      ? Math.min(S.perfectBonus, 100) : 0,
    revealMs: positiveInt(S.revealSeconds, 6, 60) * 1000,
    sound: S.sound !== false
  };
  if (settings.startMin > settings.startMax) settings.startMin = settings.startMax;
  settings.startPoints = Rules.clampStart(S.startPoints, settings.startMin, settings.startMax, settings.startMax);

  // 動作確認用: アドレスの後ろに ?speed=20 と付けると、演出が 20 倍速になる
  var speed = 1;
  var speedMatch = /[?&]speed=(\d+(?:\.\d+)?)/.exec(window.location.search);
  if (speedMatch) speed = Math.min(100, Math.max(0.1, parseFloat(speedMatch[1])));

  // 編集画面で保存した問題があれば、そちらを使う。無ければ js/questions.js。
  // questions.js に書き間違い（カンマ抜けなど）があると、一覧そのものが読めない
  var usingSaved = Array.isArray(saved.questions);
  // 設定1 は js/questions.js、設定2 は js/questions2.js が最初の問題
  var fileName = slot === 2 ? 'js/questions2.js' : 'js/questions.js';
  var fileQuestions = slot === 2 ? window.QUIZ_QUESTIONS_2 : window.QUIZ_QUESTIONS;
  var fileLoaded = Array.isArray(fileQuestions);
  var questionsLoaded = usingSaved || fileLoaded;
  var rawQuestions = usingSaved ? saved.questions : (fileLoaded ? fileQuestions : []);
  var validOnes = Rules.validQuestions(rawQuestions);
  var allQuestions = Rules.uniqueByText(validOnes);
  var unusableRows = [];   // 使えない行が上から何番目か
  rawQuestions.forEach(function (q, i) {
    if (!Rules.isValidQuestion(q)) unusableRows.push(i + 1);
  });
  var duplicateCount = validOnes.length - allQuestions.length;
  var noSourceCount = allQuestions.filter(function (q) { return !Rules.hasSource(q); }).length;

  // 編集画面（edit.js）に、いま使っている問題と設定を渡す
  window.QUIZ_CURRENT = {
    slot: slot,
    questions: rawQuestions,
    usingSaved: usingSaved,
    options: {
      questionsPerGame: settings.questionsPerGame,
      shuffle: settings.shuffle,
      teams: settings.teams,
      teamNames: settings.teamNames.slice()
    }
  };

  var state = {
    phase: 'title',      // title / intro / answer / gauge / counting / wait / ending / result
    start: settings.startPoints,
    questions: [],
    index: 0,
    turn: 0,             // いま数字を入れているチーム
    history: [],
    outcome: null,       // 終わり方
    bunchW: TEAM_LAYOUT[1].bunchW,
    resultShownAt: 0,
    token: 0             // 進行中のタイマーを無効にするための番号
  };
  var teams = [];        // チームごとの気球・風船・鳥・数字

  function $(id) { return document.getElementById(id); }

  var el = {
    viewport: $('viewport'), stage: $('stage'), crafts: $('crafts'), teamUis: $('team-uis'), bgHalves: $('bg-halves'),
    progress: $('progress'),
    gameTitle: $('game-title'), gameSubtitle: $('game-subtitle'), btnStart: $('btn-start'),
    btnSlots: [$('btn-slot1'), $('btn-slot2')], btnTeams: $('btn-teams'), btnEdit: $('btn-edit'), titleNote: $('title-note'), titleHelp: $('title-help'),
    qbox: $('qbox'), qText: $('q-text'), qSource: $('q-source'),
    answerPanel: $('answer-panel'), guessBoxes: $('guess-boxes'), keys: $('keys'), answerNote: $('answer-note'),
    revealPanel: $('reveal-panel'), revealBoxes: $('reveal-boxes'), revealAnswer: $('reveal-answer'),
    gaugeGuess: $('gauge-guess'), gaugeAnswer: $('gauge-answer'), gaugeMarks: $('gauge-marks'),
    nextHint: $('next-hint'), banner: $('banner'), flash: $('flash'),
    result: $('result'), resultTitle: $('result-title'), resultSummary: $('result-summary'),
    resultHead: $('result-head'), resultRows: $('result-rows'), btnAgain: $('btn-again')
  };
  // 気球のひな形（HTML に1つだけ書いてあり、チームの数だけ写して使う）
  var craftTemplate = el.crafts.querySelector('.craft');
  craftTemplate.remove();

  function editing() { return document.body.classList.contains('editing'); }

  // ---------- 時間 ----------

  // token が変わっていたら（やり直し・画面の移動）実行しない
  function later(fn, ms) {
    var token = state.token;
    setTimeout(function () {
      if (token === state.token) fn();
    }, ms / speed);
  }

  // from から to へ ms かけて少しずつ動かす
  function tween(from, to, ms, update, done) {
    var token = state.token;
    var duration = Math.max(1, ms / speed);
    var t0 = Date.now();
    function frame() {
      if (token !== state.token) return;
      var p = Math.min(1, (Date.now() - t0) / duration);
      update(from + (to - from) * p);
      if (p < 1) setTimeout(frame, 16); else done();
    }
    frame();
  }

  // ---------- 音（ファイルを使わず、ブラウザーの機能で鳴らす） ----------

  var audioCtx = null;
  function beep(freq, ms, type, volume) {
    if (!settings.sound) return;
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { settings.sound = false; return; }
      if (!audioCtx) audioCtx = new Ctx();
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      var end = audioCtx.currentTime + ms / 1000;
      osc.type = type || 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(volume || 0.07, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(end);
    } catch (err) {
      console.warn('音を鳴らせないため、音を止めます:', err);
      settings.sound = false;
    }
  }

  // ---------- 舞台の大きさ ----------

  function fit() {
    var scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    el.stage.style.transform = 'scale(' + scale + ')';
  }

  function setScene(name) { el.stage.setAttribute('data-scene', name); }

  function levelOf(points) {
    return Rules.level(points, state.start);
  }

  // チームの背景（と気球の高さ・ひもの色）を、その数に合った景色にする
  function setLevel(T, level) {
    T.craft.setAttribute('data-level', level);
    T.bg.setAttribute('data-level', level);
  }

  // 舞台全体の分（写真が読めないときの絵の景色・1チームのひもの色）は、いちばん多いチームに合わせる
  function setStageLevel() {
    var most = Math.max.apply(null, teams.map(function (T) { return T.shown; }));
    el.stage.setAttribute('data-level', levelOf(most));
  }

  // 全チームの背景をそろえ直す。forced を渡すと、数に関係なくその景色にする
  function applyLevels(forced) {
    teams.forEach(function (T) {
      setLevel(T, forced || levelOf(T.shown));
      T.bg.classList.remove('out');
    });
    if (forced) el.stage.setAttribute('data-level', forced); else setStageLevel();
  }

  // 「のこり」の数を出す。背景は、数が変わったその場で合わせる（境目をまたぐと景色が縦に流れる）
  function showPoints(T, n) {
    T.shown = n;
    T.pointsEl.textContent = String(n);
    if (state.phase === 'title') return;   // タイトルでは景色を変えない
    setLevel(T, levelOf(n));
    setStageLevel();
  }

  function flash(onMiddle) {
    el.flash.classList.add('on');
    later(function () {
      onMiddle();
      el.flash.classList.remove('on');
    }, 700);
  }

  // ---------- チーム（気球・札・予想の枠をチームの数だけ作る） ----------

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // 予想の枠（名前・数字・%）
  function makeGuessBox(i, label) {
    var box = make('div', 'pbox guess t' + i);
    box.appendChild(make('span', '', label));
    var b = make('b', '', '');
    box.appendChild(b);
    box.appendChild(make('i', '', '%'));
    return { box: box, value: b };
  }

  function buildTeams(count) {
    var L = TEAM_LAYOUT[count];
    el.crafts.textContent = '';
    el.teamUis.textContent = '';
    el.guessBoxes.textContent = '';
    el.revealBoxes.textContent = '';
    el.gaugeMarks.textContent = '';
    el.bgHalves.textContent = '';
    el.stage.setAttribute('data-teams', String(count));
    state.bunchW = L.bunchW;
    teams = [];

    for (var i = 0; i < count; i++) {
      var name = count === 1 ? '' : settings.teamNames[i];
      var label = count === 1 ? '予想' : name;

      var craft = craftTemplate.cloneNode(true);
      craft.classList.add('t' + i);
      craft.style.left = L.x[i] + 'px';
      craft.style.setProperty('--craft-scale', String(L.scale));
      if (count > 1) craft.querySelector('.basket').setAttribute('data-label', Array.from(name)[0] || '');
      el.crafts.appendChild(craft);

      // このチームの背景（1チームなら全面、2チームなら左右の半分）。写真 4 枚を縦につなげておく
      var bg = make('div', 'bg-half t' + i + (count === 1 ? ' full' : ''));
      var strip = make('div', 'bg-strip');
      ['over', 'high', 'mid', 'low'].forEach(function (name) { strip.appendChild(make('div', 'photo ph-' + name)); });
      bg.appendChild(strip);
      el.bgHalves.appendChild(bg);

      var ui = make('div', 'team-ui t' + i);
      var nameEl = make('div', 'team-name', name);
      nameEl.addEventListener('click', renameHandler(i));   // タイトル画面で押すと、名前を変えられる
      ui.appendChild(nameEl);
      var badgeDiff = make('div', 'badge diff');
      badgeDiff.hidden = true;
      badgeDiff.appendChild(make('span', '', '誤差'));
      var diffEl = make('b', '', '');
      badgeDiff.appendChild(diffEl);
      ui.appendChild(badgeDiff);
      var badgePoints = make('div', 'badge points');
      badgePoints.appendChild(make('span', '', 'のこり'));
      var pointsEl = make('b', '', '');
      badgePoints.appendChild(pointsEl);
      ui.appendChild(badgePoints);
      el.teamUis.appendChild(ui);

      var answerBox = makeGuessBox(i, label);
      el.guessBoxes.appendChild(answerBox.box);
      var revealBox = makeGuessBox(i, label);
      el.revealBoxes.appendChild(revealBox.box);
      var mark = make('div', 'gauge-mark t' + i);
      el.gaugeMarks.appendChild(mark);

      teams.push({
        i: i,
        name: name,
        craft: craft,
        bg: bg,
        balloonsEl: craft.querySelector('.balloons'),
        stringsEl: craft.querySelector('.strings'),
        bird: craft.querySelector('.bird'),
        badgeDiff: badgeDiff, diffEl: diffEl, pointsEl: pointsEl,
        answerBox: answerBox.box, answerValue: answerBox.value,
        revealValue: revealBox.value, mark: mark,
        // 鳥が入ってくる側と出ていく側（2チームのときは、となりの気球を横切らないよう外側から）
        homeX: count === 2 && i === 0 ? -BIRD_HOME_X : BIRD_HOME_X,
        leaveX: count === 2 && i === 1 ? BIRD_HOME_X : -BIRD_HOME_X,
        birdX: BIRD_HOME_X,
        points: state.start,
        shown: state.start,   // 画面に出している数（消している途中は points と違う）
        list: [],             // 付いている風船（要素・ひも・場所）
        slots: [],            // 風船の場所が埋まっているか
        guessText: '',
        guess: null
      });
    }
  }

  // ---------- 気球の風船 ----------
  // 座標は「かごの上の真ん中」が 0,0（.craft の中）。風船はかごの上に束で並べる。

  // 風船の並べ方: 上いっぱいに、数に合った段数で横へ広げる
  function layout() {
    var cap = Math.max(state.start, 1);
    var rows = cap <= 12 ? 1 : cap <= 30 ? 2 : cap <= 50 ? 3 : cap <= 75 ? 4 : 5;
    var cols = Math.ceil(cap / rows);
    return { cap: cap, rows: rows, cols: cols, gap: Math.min(96, state.bunchW / cols) };
  }

  // k 番目の場所。まん中の列から外へ向かって埋まる。最初の数を超えた分は、すき間に重ねて置く
  function slotPos(k) {
    var L = layout();
    var half = state.bunchW / 2;
    var extra = Math.floor(k / L.cap);
    var j = k % L.cap;
    var row = j % L.rows;
    var n = Math.floor(j / L.rows);
    var offset = n % 2 ? (n + 1) / 2 : -n / 2;           // 0, 1, -1, 2, -2, …
    var x = (offset - (L.cols % 2 ? 0 : 0.5)) * L.gap;    // 列が偶数なら半分ずらして左右をそろえる
    x += (row % 2 ? L.gap / 4 : -L.gap / 4) * (L.rows > 1 ? 1 : 0);   // 段ごとに互い違い
    x += (extra % 2) * L.gap / 2;
    x = Math.max(-half, Math.min(half, x));
    var top = BUNCH_Y - (L.rows - 1) * ROW_GAP / 2;
    var y = top + row * ROW_GAP + Math.pow(x / half, 2) * 22 + (extra % 3) * ROW_GAP / 2;
    return { x: x, y: y, z: row * 2 + (extra % 3) };
  }

  function addBalloon(T, animated) {
    var k = 0;
    while (T.slots[k]) k += 1;   // 空いている一番内側の場所
    T.slots[k] = true;
    var p = slotPos(k);

    var line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    line.setAttribute('x1', p.x.toFixed(1));
    line.setAttribute('y1', (p.y + 44).toFixed(1));
    line.setAttribute('x2', (p.x * 0.05).toFixed(1));
    line.setAttribute('y2', '0');
    T.stringsEl.appendChild(line);

    var node = document.createElement('div');
    node.className = animated ? 'balloon in' : 'balloon';
    node.style.left = p.x.toFixed(1) + 'px';
    node.style.top = p.y.toFixed(1) + 'px';
    node.style.zIndex = String(p.z);   // 下の段の風船を手前に
    node.style.setProperty('--hue', String(HUES[Math.floor(Math.random() * HUES.length)]));
    T.balloonsEl.appendChild(node);

    T.list.push({ node: node, line: line, slot: k, x: p.x, y: p.y });
  }

  function resetBalloons(T, count) {
    T.balloonsEl.textContent = '';
    T.stringsEl.textContent = '';
    T.craft.classList.remove('rise', 'fall');
    T.bird.classList.remove('on', 'peck');
    T.list = [];
    T.slots = [];
    for (var i = 0; i < count; i++) addBalloon(T, false);
  }

  // 鳥のくちばしの先を x,y へ向かわせる（進む向きに体を向ける）
  function moveBird(T, x, y, ms, facingRight) {
    var toRight = typeof facingRight === 'boolean' ? facingRight : x > T.birdX;
    T.bird.classList.toggle('right', toRight);
    T.bird.style.transitionDuration = Math.max(1, Math.round(ms / speed)) + 'ms';
    T.bird.style.left = (toRight ? x - 117 : x - 3).toFixed(1) + 'px';
    T.bird.style.top = (y - 31).toFixed(1) + 'px';
    T.birdX = x;
  }

  function birdEnter(T, done) {
    var fromRight = T.homeX > 0;
    T.birdX = T.homeX;
    T.bird.classList.toggle('right', !fromRight);
    T.bird.style.transitionDuration = '0ms';
    T.bird.style.left = T.homeX + 'px';
    T.bird.style.top = (BUNCH_Y - 40) + 'px';
    void T.bird.offsetWidth;   // いまの位置を確定させてから動かす
    T.bird.classList.add('on');
    moveBird(T, (fromRight ? 1 : -1) * (state.bunchW / 2 - 10), BUNCH_Y, 350);
    later(done, 350);
  }

  function birdLeave(T) {
    moveBird(T, T.leaveX, BUNCH_Y - 60, 700);
    later(function () { T.bird.classList.remove('on'); }, 700);
  }

  // 鳥が飛んでいって、風船を1個割る。count 個割り終えたら done
  function popBalloons(T, count, interval, done) {
    if (count <= 0 || T.list.length === 0) {
      birdLeave(T);
      done();
      return;
    }
    var i = Math.floor(Math.random() * T.list.length);
    var b = T.list.splice(i, 1)[0];
    T.slots[b.slot] = false;
    // 割るより先に鳥が着くよう、移動の時間を間隔より短くする
    var fromRight = b.x < T.birdX;   // 飛んできた側から突く（体の向きもそれに合わせる）
    moveBird(T, b.x + (fromRight ? 28 : -28), b.y, Math.min(200 * speed, interval * 0.7), !fromRight);
    later(function () {
      b.node.classList.add('pop');
      T.bird.classList.remove('peck');
      void T.bird.offsetWidth;   // 突く動きを毎回はじめから
      T.bird.classList.add('peck');
      b.line.remove();
      setTimeout(function () { b.node.remove(); }, 260);
      showPoints(T, T.shown - 1);
      beep(170 + Math.random() * 90, 70, 'square', 0.06);
      popBalloons(T, count - 1, interval, done);
    }, interval);
  }

  function inflate(T, count, done) {
    if (count <= 0) { done(); return; }
    addBalloon(T, true);
    showPoints(T, T.shown + 1);
    beep(880 + (settings.perfectBonus - count) * 60, 160, 'sine', 0.08);
    later(function () { inflate(T, count - 1, done); }, 300);
  }

  // ---------- 進み具合 ----------

  function renderProgress() {
    el.progress.textContent = '';
    if (state.questions.length > 12) {   // 多いときは、マスを並べずに「3 / 30」と出す
      var one = document.createElement('li');
      one.className = 'now count';
      one.textContent = (state.index + 1) + ' / ' + state.questions.length;
      el.progress.appendChild(one);
      return;
    }
    for (var i = 0; i < state.questions.length; i++) {
      var li = document.createElement('li');
      li.textContent = String(i + 1);
      if (i < state.index) li.className = 'done';
      else if (i === state.index) li.className = 'now';
      el.progress.appendChild(li);
    }
  }

  // ---------- タイトル ----------

  function hidePlayParts() {
    el.qbox.hidden = true;
    el.answerPanel.hidden = true;
    el.revealPanel.hidden = true;
    el.nextHint.hidden = true;
    el.banner.hidden = true;
    el.result.hidden = true;
    el.flash.classList.remove('on');
    teams.forEach(function (T) { T.badgeDiff.hidden = true; });
  }

  function goTitle() {
    state.token += 1;
    state.phase = 'title';
    state.questions = [];
    state.history = [];
    state.outcome = null;
    state.index = 0;
    hidePlayParts();
    setScene('title');
    teams.forEach(function (T) {
      T.points = state.start;
      resetBalloons(T, state.start);
      showPoints(T, state.start);
    });
    applyLevels('high');
    el.btnTeams.textContent = 'チーム数：' + teams.length;
    el.titleHelp.textContent = 'クリックかスペースキーでスタート　／　↑↓ で最初の風船の数を変える' +
      (teams.length > 1 ? '　／　チーム名を押すと名前を変えられる' : '');
    renderTitleNote();
    el.btnStart.focus();
  }

  function changeStart(delta) {
    if (state.phase !== 'title') return;
    var next = Rules.clampStart(state.start + delta, settings.startMin, settings.startMax, settings.startPoints);
    if (next === state.start) return;
    state.start = next;
    teams.forEach(function (T) {
      T.points = next;
      resetBalloons(T, next);
      showPoints(T, next);
    });
    beep(delta > 0 ? 700 : 500, 80, 'square', 0.04);
  }

  // タイトル画面でチーム名を押したら、名前を聞いて変える（この PC に覚えておく）
  function renameHandler(index) {
    return function (e) {
      e.stopPropagation();
      if (state.phase !== 'title' || editing()) return;
      var answer = window.prompt((index === 0 ? '左' : '右') + 'のチームの名前を入れてください（' + Store.MAX_NAME + ' 文字まで）', settings.teamNames[index]);
      if (answer === null) return;   // キャンセル
      var names = settings.teamNames.slice();
      names[index] = answer;
      var cleaned = Store.cleanOptions({ teamNames: names }).teamNames;
      if (!cleaned) {
        window.alert('名前を1文字以上入れてください。');
        return;
      }
      settings.teamNames = cleaned;
      window.QUIZ_CURRENT.options.teamNames = cleaned.slice();
      if (!Store.saveOptions({ teamNames: cleaned })) {
        console.warn('チームの名前を保存できませんでした（開き直すと元の名前に戻ります）');
      }
      buildTeams(teams.length);
      goTitle();
    };
  }

  // タイトル画面で、1チームと2チームを切り替える（選んだ数はこの PC に覚えておく）
  function toggleTeams() {
    if (state.phase !== 'title' || editing()) return;
    settings.teams = teams.length === 1 ? 2 : 1;
    if (!Store.saveOptions({ teams: settings.teams })) {
      console.warn('チームの数を保存できませんでした（開き直すと元の数に戻ります）');
    }
    window.QUIZ_CURRENT.options.teams = settings.teams;
    buildTeams(settings.teams);
    goTitle();
    beep(700, 80, 'square', 0.04);
  }

  function renderTitleNote() {
    var notes = [];
    if (usingSaved) {
      notes.push('★ 設定' + slot + '：この PC に保存した問題（' + allQuestions.length + ' 問）を使っています（' + fileName + ' は使いません。戻すときは「問題を編集」から）。');
    }
    if (!questionsLoaded) {
      notes.push(fileName + ' を読めません。カンマ「,」の抜けや、引用符「\'」の閉じ忘れ・全角の記号がないか確かめてください。');
    } else if (allQuestions.length === 0) {
      notes.push('使える問題がありません。「問題を編集」から問題を足してください。');
    } else if (allQuestions.length < settings.questionsPerGame) {
      notes.push('問題が ' + allQuestions.length + ' 問しかないため、' + allQuestions.length + ' 問で遊びます。');
    }
    if (unusableRows.length > 0) {
      notes.push('使えない問題があります（上から ' + unusableRows.slice(0, 10).join('・') + ' 番目' +
        (unusableRows.length > 10 ? ' ほか' : '') + '。問題文が空か、答えが 0〜100 の整数ではありません）。');
    }
    if (duplicateCount > 0) {
      notes.push('同じ問題文の行が ' + duplicateCount + ' 行あります（1つだけ使います）。');
    }
    el.titleNote.textContent = notes.join(' ');
    el.btnStart.disabled = allQuestions.length === 0;
  }

  // ---------- スタート（地上から空へ） ----------

  function startGame() {
    if (state.phase !== 'title' || allQuestions.length === 0 || editing()) return;
    state.token += 1;
    state.phase = 'intro';
    state.questions = settings.shuffle
      ? Rules.pickQuestions(allQuestions, settings.questionsPerGame)
      : allQuestions.slice(0, settings.questionsPerGame);
    state.index = 0;
    state.history = [];
    state.outcome = null;
    teams.forEach(function (T) { T.points = state.start; });
    el.btnStart.blur();
    beep(660, 200, 'sine', 0.08);
    flash(function () {
      setScene('play');
      renderProgress();
    });
    later(showQuestion, 3000);
  }

  // ---------- 問題 ----------

  function sourceText(q) {
    var parts = [];
    if (Rules.hasSource(q)) parts.push(q.source.trim());
    if (typeof q.year === 'number' && Number.isFinite(q.year)) parts.push(q.year + '年');
    return parts.length ? '参考: ' + parts.join('・') : '';
  }

  function showQuestion() {
    var q = state.questions[state.index];
    state.phase = 'answer';
    state.turn = 0;
    applyLevels();
    renderProgress();

    el.nextHint.hidden = true;
    el.revealPanel.hidden = true;
    el.qText.textContent = q.text;
    el.qText.classList.toggle('long', Array.from(q.text).length > 40);   // 長い問題文は字を小さくする
    el.qSource.textContent = sourceText(q);
    teams.forEach(function (T) {
      T.badgeDiff.hidden = true;
      T.guessText = '';
      T.guess = null;
      T.answerValue.textContent = '';
    });

    // 上から降りてくる（2チームのときは、両方の気球が見えるよう最初から上に置く）
    el.qbox.classList.toggle('up', teams.length > 1);
    el.qbox.classList.add('drop');
    el.qbox.hidden = false;
    void el.qbox.offsetWidth;   // いまの位置を確定させてから動かす
    el.qbox.classList.remove('drop');
    beep(440, 180, 'sine', 0.07);

    renderTurn();
    el.answerPanel.hidden = false;
  }

  // いま入れているチームの枠を目立たせる
  function renderTurn() {
    teams.forEach(function (T, i) {
      T.answerBox.classList.toggle('active', teams.length > 1 && i === state.turn);
      T.answerBox.classList.toggle('waiting', i > state.turn);
    });
    el.answerNote.classList.remove('error');
    el.answerNote.textContent = teams.length > 1 ? teams[state.turn].name + ' の予想を入れて GO' : '';
  }

  function pressDigit(d) {
    if (state.phase !== 'answer') return;
    var T = teams[state.turn];
    var next = Rules.appendDigit(T.guessText, d);
    if (next !== T.guessText) beep(900, 50, 'square', 0.04);
    T.guessText = next;
    T.answerValue.textContent = next;
    renderTurn();
  }

  function pressDelete() {
    if (state.phase !== 'answer') return;
    var T = teams[state.turn];
    if (T.guessText === '' && state.turn > 0) {
      state.turn -= 1;   // 何も入っていないときは、前のチームの入力に戻る
    } else {
      T.guessText = T.guessText.slice(0, -1);
      T.answerValue.textContent = T.guessText;
    }
    renderTurn();
    beep(400, 60, 'square', 0.04);
  }

  // ---------- 決定 → 正解の棒 ----------

  function submitGuess() {
    if (state.phase !== 'answer') return;
    var T = teams[state.turn];
    var parsed = Rules.parseGuess(T.guessText);
    if (!parsed.ok) {
      el.answerNote.classList.add('error');
      el.answerNote.textContent = '0〜100 の数字を入れてください。';
      return;
    }
    T.guess = parsed.value;
    beep(600, 150, 'sine', 0.08);
    if (state.turn < teams.length - 1) {
      state.turn += 1;
      renderTurn();
      return;
    }
    startGauge();
  }

  function startGauge() {
    var q = state.questions[state.index];
    state.phase = 'gauge';

    el.answerPanel.hidden = true;
    el.qbox.classList.add('up');
    el.revealAnswer.textContent = '';
    var highest = 0;
    teams.forEach(function (T) {
      T.revealValue.textContent = String(T.guess);
      T.mark.style.left = T.guess + '%';
      highest = Math.max(highest, T.guess);
    });
    // 1チームのときだけ、予想までを黄色い棒で塗る
    el.gaugeGuess.style.width = teams.length === 1 ? teams[0].guess + '%' : '0';
    setGauge(0);
    el.revealPanel.hidden = false;

    later(function () {
      runGauge(Rules.revealPlan(highest, q.answer, settings.revealMs), 0, 0, function () {
        setGauge(q.answer);
        el.revealAnswer.textContent = String(q.answer);
        beep(1200, 350, 'sine', 0.1);
        announce(q);
      });
    }, 1000);
  }

  var lastTick = 0;
  function setGauge(pct) {
    el.gaugeAnswer.style.width = pct + '%';
    el.gaugeAnswer.style.background = 'hsl(' + Math.round(45 - pct * 0.45) + ', 100%, 50%)';
  }

  function runGauge(plan, i, from, done) {
    if (i >= plan.length) { done(); return; }
    tween(from, plan[i].to, plan[i].ms, function (pct) {
      setGauge(pct);
      var now = Date.now();
      if (now - lastTick > 110) {   // 棒が伸びるほど高い音
        lastTick = now;
        beep(260 + pct * 7, 60, 'sawtooth', 0.025);
      }
    }, function () {
      runGauge(plan, i + 1, plan[i].to, done);
    });
  }

  // ---------- 正解発表 → 風船が減る・増える（チームごとに同時に進める） ----------

  function announce(q) {
    state.phase = 'counting';
    var results = teams.map(function (T) {
      return Rules.judge(T.points, T.guess, q.answer, settings.perfectBonus);
    });
    var perfectNames = [];
    var pending = teams.length;

    function oneDone() {
      pending -= 1;
      if (pending > 0) return;
      el.banner.hidden = true;
      var row = { text: q.text, answer: q.answer, teams: [] };
      teams.forEach(function (T, i) {
        var r = results[i];
        T.points = r.points;
        showPoints(T, r.points);
        row.teams.push({ guess: T.guess, diff: r.diff, perfect: r.perfect, points: r.points });
      });
      state.history.push(row);
      afterCount();
    }

    teams.forEach(function (T, i) {
      var r = results[i];
      T.diffEl.textContent = String(r.diff);
      T.badgeDiff.hidden = false;
      if (r.perfect) {
        perfectNames.push(T.name);
        later(function () {
          inflate(T, r.change, function () { later(oneDone, 1200); });
        }, 1500);
      } else {
        later(function () {
          birdEnter(T, function () {
            popBalloons(T, -r.change, Rules.popInterval(r.diff), oneDone);
          });
        }, 700);
      }
    });

    if (perfectNames.length > 0) {
      later(function () {
        var all = perfectNames.length === teams.length;
        showBanner(all ? 'PERFECT!' : perfectNames[0] + ' PERFECT!', '', false);
        beep(1320, 500, 'sine', 0.1);
      }, 500);
    }
  }

  function afterCount() {
    var isLast = state.index >= state.questions.length - 1;
    var anyOut = teams.some(function (T) { return Rules.isOut(T.points); });
    if (anyOut || isLast) { ending(); return; }
    later(function () {
      state.phase = 'wait';
      el.nextHint.hidden = false;
    }, 1000);
  }

  function next() {
    if (state.phase !== 'wait') return;
    state.index += 1;
    showQuestion();
  }

  // ---------- 終わり ----------

  function showBanner(text, className, letterByLetter) {
    el.banner.textContent = '';
    // 長い文字は小さくして、横に収める
    var size = Array.from(text).length > 14 ? ' tiny' : Array.from(text).length > 9 ? ' small' : '';
    el.banner.className = (className + size).trim();
    el.banner.hidden = false;
    if (!letterByLetter) { el.banner.textContent = text; return; }
    text.split('').forEach(function (ch, i) {
      later(function () {
        var span = document.createElement('span');
        span.textContent = ch === ' ' ? ' ' : ch;
        el.banner.appendChild(span);
        beep(180 + i * 12, 90, 'square', 0.05);
      }, i * 100);
    });
  }

  // 終わり方を決める。
  //   clear … 最後まで風船が残った（1チーム） / over … 風船がすべて割れた（1チーム、または2チームとも）
  //   win … どちらかの勝ち（2チーム） / draw … 同じ数で引き分け（2チーム）
  function decideOutcome() {
    var o = Rules.outcome(teams.map(function (T) { return T.points; }));
    return o.type === 'win' ? { type: 'win', winner: teams[o.winner] } : o;
  }

  function fanfare() {
    beep(784, 200, 'sine', 0.09);
    later(function () { beep(1047, 400, 'sine', 0.09); }, 200);
  }

  function ending() {
    var outcome = decideOutcome();
    state.outcome = outcome;
    state.phase = 'ending';
    el.qbox.hidden = true;
    el.revealPanel.hidden = true;
    teams.forEach(function (T) { T.badgeDiff.hidden = true; });

    if (outcome.type === 'over') {
      setScene('gameover');
      teams.forEach(function (T) { T.bg.classList.add('out'); });
      later(function () { showBanner('GAME OVER', 'over', true); }, 3000);
      later(showResult, 6500);
      return;
    }
    // 風船がすべて割れたチームの気球は、下へ落ちる
    teams.forEach(function (T) {
      if (Rules.isOut(T.points)) {
        T.craft.classList.add('fall');
        T.bg.classList.add('out');   // 落ちた側は暗くする
      }
    });
    later(function () {
      if (outcome.type === 'clear') showBanner('CLEAR!', '', false);
      else if (outcome.type === 'draw') showBanner('引き分け！', '', false);
      else showBanner(outcome.winner.name + 'の勝ち！', '', false);
      teams.forEach(function (T) {
        if (outcome.type !== 'win' || T === outcome.winner) T.craft.classList.add('rise');
      });
      fanfare();
    }, 2000);
    later(showResult, 5500);
  }

  function showResult() {
    state.token += 1;
    state.phase = 'result';
    state.resultShownAt = Date.now();
    el.banner.hidden = true;
    var outcome = state.outcome;
    var count = state.history.length;
    var two = teams.length > 1;
    var score = teams.map(function (T) { return T.name + ' ' + T.points + ' 個'; }).join('・');

    if (outcome.type === 'over') {
      el.resultTitle.textContent = 'GAME OVER';
      el.resultSummary.textContent = two
        ? '第 ' + count + ' 問で、両チームとも風船がすべて割れました。引き分けです。'
        : '第 ' + count + ' 問で、風船がすべて割れました。';
    } else if (outcome.type === 'clear') {
      el.resultTitle.textContent = 'CLEAR!';
      el.resultSummary.textContent = count + ' 問を終えて、風船が ' + teams[0].points + ' 個のこりました。';
    } else if (outcome.type === 'draw') {
      el.resultTitle.textContent = '引き分け！';
      el.resultSummary.textContent = count + ' 問を終えて、のこりは ' + score + ' でした。';
    } else {
      el.resultTitle.textContent = outcome.winner.name + 'の勝ち！';
      var loserOut = teams.some(function (T) { return Rules.isOut(T.points); });
      el.resultSummary.textContent = loserOut
        ? '第 ' + count + ' 問で勝負がつきました。のこりは ' + score + ' です。'
        : count + ' 問を終えて、のこりは ' + score + ' でした。';
    }

    // 表の見出し
    el.resultHead.textContent = '';
    var headRow = document.createElement('tr');
    var heads = two ? ['問', '問題', '正解'] : ['問', '問題', '予想', '正解', '誤差', 'のこり'];
    if (two) teams.forEach(function (T) { heads.push(T.name + ' 予想', 'のこり'); });
    heads.forEach(function (h) { headRow.appendChild(make('th', '', h)); });
    el.resultHead.appendChild(headRow);

    el.resultRows.textContent = '';
    state.history.forEach(function (h, i) {
      var tr = document.createElement('tr');
      addCell(tr, String(i + 1), '');
      addCell(tr, h.text, 'q');
      if (two) {
        addCell(tr, h.answer + '%', '');
        h.teams.forEach(function (t) {
          addCell(tr, t.guess + '%（' + (t.perfect ? 'ぴったり' : '誤差 ' + t.diff) + '）', t.perfect ? 'perfect' : '');
          addCell(tr, String(t.points), '');
        });
      } else {
        var t = h.teams[0];
        addCell(tr, t.guess + '%', '');
        addCell(tr, h.answer + '%', '');
        addCell(tr, t.perfect ? 'ぴったり' : String(t.diff), t.perfect ? 'perfect' : '');
        addCell(tr, String(t.points), '');
      }
      el.resultRows.appendChild(tr);
    });
    el.result.hidden = false;
    el.btnAgain.focus();
  }

  function addCell(tr, text, className) {
    tr.appendChild(make('td', className, text));
  }

  // ---------- 入力 ----------

  function buildKeys() {
    el.keys.textContent = '';
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'].forEach(function (d) {
      el.keys.appendChild(makeKey(d, 'key', function () { pressDigit(d); }));
    });
    el.keys.appendChild(makeKey('GO', 'key round go', submitGuess));
    el.keys.appendChild(makeKey('けす', 'key round del', pressDelete));
  }

  function makeKey(label, className, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    b.addEventListener('click', function (e) {
      e.stopPropagation();   // 舞台のクリック（次の問題へ）と混ざらないように
      b.blur();              // フォーカスを残すと、Enter や Space でこのボタンがもう一度押されてしまう
      onClick();
    });
    return b;
  }

  function onKeyDown(e) {
    if (editing()) return;   // 編集画面を開いている間は、ゲームのキー操作を受けない
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    var key = e.key;
    var isEnter = key === 'Enter';
    var isSpace = key === ' ' || key === 'Spacebar';
    var onButton = e.target && e.target.tagName === 'BUTTON';

    if (state.phase === 'title') {
      if (key === 'ArrowUp') { changeStart(settings.startStep); e.preventDefault(); return; }
      if (key === 'ArrowDown') { changeStart(-settings.startStep); e.preventDefault(); return; }
      if ((isEnter || isSpace) && !onButton) { startGame(); e.preventDefault(); }
      return;
    }
    if (state.phase === 'answer') {
      if (/^[0-9]$/.test(key)) { pressDigit(key); e.preventDefault(); return; }
      if (key === 'Backspace' || key === 'Delete') { pressDelete(); e.preventDefault(); return; }
      if (isEnter) { submitGuess(); e.preventDefault(); }
      return;
    }
    if (state.phase === 'wait' && (isEnter || isSpace)) { next(); e.preventDefault(); return; }
    if (state.phase === 'result' && (isEnter || isSpace)) {
      // 結果が出てすぐのキーは受けない（連打で一覧を見る前にタイトルへ戻らないように）
      if (Date.now() - state.resultShownAt < RESULT_GUARD_MS) { e.preventDefault(); return; }
      if (!onButton) { goTitle(); e.preventDefault(); }
    }
  }

  // 名前を1文字ずつ色違いで置く（少しずつ傾ける）
  function renderLetters(node, text) {
    node.textContent = '';
    Array.from(text).forEach(function (ch, i) {
      var span = document.createElement('span');
      span.textContent = ch === ' ' ? ' ' : ch;
      span.setAttribute('data-ch', span.textContent);   // 白いふちの層（CSS の ::before）が同じ文字を描く
      span.style.setProperty('--c', TITLE_COLORS[i % TITLE_COLORS.length]);
      span.style.setProperty('--r', (i % 2 ? 3 : -3) + 'deg');
      node.appendChild(span);
    });
  }

  // ---------- 始まり ----------

  document.title = settings.title;
  renderLetters(el.gameTitle, settings.title);
  renderLetters(el.gameSubtitle, settings.subtitle);

  buildKeys();
  buildTeams(settings.teams);
  el.btnStart.addEventListener('click', function (e) { e.stopPropagation(); startGame(); });
  // 設定1・設定2 の切り替え。選んだ番号を覚えて読み直す（その設定のチーム名・問題になる）
  el.btnSlots.forEach(function (btn, i) {
    var n = i + 1;
    btn.classList.toggle('on', n === slot);
    btn.setAttribute('aria-pressed', n === slot ? 'true' : 'false');
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      btn.blur();
      if (state.phase !== 'title' || editing() || n === slot) return;
      if (!Store.setSlot(n)) {
        window.alert('このブラウザーでは設定を切り替えられません（保存場所を使えません）。');
        return;
      }
      window.location.reload();
    });
  });
  el.btnTeams.addEventListener('click', function (e) { e.stopPropagation(); el.btnTeams.blur(); toggleTeams(); });
  el.btnEdit.addEventListener('click', function (e) {
    e.stopPropagation();
    el.btnEdit.blur();
    if (state.phase === 'title' && !editing() && window.QuizEditor) window.QuizEditor.open();
  });
  el.btnAgain.addEventListener('click', function (e) {
    e.stopPropagation();
    // 結果が出てすぐのクリックは受けない（演出中の連打で一覧を見る前に戻らないように）
    if (Date.now() - state.resultShownAt < RESULT_GUARD_MS) return;
    goTitle();
  });
  el.stage.addEventListener('click', next);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', fit);

  fit();
  goTitle();
})();
