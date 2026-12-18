// 編集画面で直した問題と設定を、この PC のブラウザーに保存する・読み出す。
// 中身の点検と文字への変換はここに置く（画面には触らない）。ブラウザーでは window.QuizStore、Node では require で使う。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.QuizStore = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var KEY = 'bonenkai-balloon.v1';          // 設定1 の保存先（設定2 は末尾に .slot2 を付ける）
  var SLOT_KEY = 'bonenkai-balloon.slot';   // いま選んでいる設定の番号
  var MAX_TEXT = 80;     // 画面の問題の枠に収まる長さ
  var MAX_SOURCE = 100;
  var MAX_NAME = 8;
  var MAX_QUESTIONS = 300;

  // 全角の数字を半角にして、前後の空白を取る
  function digits(value) {
    return String(value == null ? '' : value)
      .replace(/[０-９]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0); })
      .trim();
  }

  function text(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  // 何も書かれていない行か
  function isEmptyRow(row) {
    if (!row) return true;
    return text(row.text) === '' && digits(row.answer) === '' && text(row.source) === '' && digits(row.year) === '';
  }

  // 1行を点検して、保存できる形にする。だめなら ok: false と理由
  function cleanRow(row) {
    var t = text(row && row.text);
    if (t === '') return { ok: false, error: '問題文が空です' };
    if (t.length > MAX_TEXT) return { ok: false, error: '問題文が長すぎます（' + MAX_TEXT + ' 文字まで）' };

    var a = digits(row.answer);
    if (!/^\d{1,3}$/.test(a) || parseInt(a, 10) > 100) return { ok: false, error: '答えは 0〜100 の整数で入れてください' };

    var value = { text: t, answer: parseInt(a, 10) };

    var s = text(row.source);
    if (s.length > MAX_SOURCE) return { ok: false, error: '出典が長すぎます（' + MAX_SOURCE + ' 文字まで）' };
    if (s !== '') value.source = s;

    var y = digits(row.year);
    if (y !== '') {
      if (!/^\d{4}$/.test(y) || parseInt(y, 10) < 1900 || parseInt(y, 10) > 2100) {
        return { ok: false, error: '年は 1900〜2100 の数字で入れてください（無ければ空のまま）' };
      }
      value.year = parseInt(y, 10);
    }
    return { ok: true, value: value };
  }

  // 一覧をまとめて点検する。空の行は飛ばす。errors は { row: 上から何番目, error: 理由 }
  function cleanRows(rows) {
    var questions = [];
    var errors = [];
    var seen = {};
    (Array.isArray(rows) ? rows : []).forEach(function (row, i) {
      if (isEmptyRow(row)) return;
      var r = cleanRow(row);
      if (!r.ok) { errors.push({ row: i + 1, error: r.error }); return; }
      var key = 'q:' + r.value.text;
      if (seen[key]) { errors.push({ row: i + 1, error: seen[key] + ' 番目と同じ問題文です' }); return; }
      seen[key] = i + 1;
      questions.push(r.value);
    });
    if (questions.length > MAX_QUESTIONS) errors.push({ row: MAX_QUESTIONS + 1, error: '問題は ' + MAX_QUESTIONS + ' 問までです' });
    return { questions: questions, errors: errors };
  }

  // 設定のうち、正しい形のものだけを残す
  function cleanOptions(o) {
    var out = {};
    if (!o || typeof o !== 'object') return out;
    if (Number.isInteger(o.questionsPerGame) && o.questionsPerGame >= 1 && o.questionsPerGame <= 50) out.questionsPerGame = o.questionsPerGame;
    if (typeof o.shuffle === 'boolean') out.shuffle = o.shuffle;
    if (o.teams === 1 || o.teams === 2) out.teams = o.teams;
    if (Array.isArray(o.teamNames) && o.teamNames.length === 2) {
      var names = o.teamNames.map(function (n) { return Array.from(text(n)).slice(0, MAX_NAME).join(''); });
      if (names[0] !== '' && names[1] !== '') out.teamNames = names;
    }
    return out;
  }

  // 保存してある文字を読む。壊れていたら「保存なし」として扱う
  function parseSaved(savedText) {
    var empty = { questions: null, options: {} };
    if (typeof savedText !== 'string' || savedText === '') return empty;
    var data;
    try {
      data = JSON.parse(savedText);
    } catch (err) {
      return empty;
    }
    if (!data || typeof data !== 'object') return empty;
    var questions = null;
    if (Array.isArray(data.questions)) {
      questions = cleanRows(data.questions).questions.slice(0, MAX_QUESTIONS);
    }
    return { questions: questions, options: cleanOptions(data.options) };
  }

  // questions は一覧か null（null なら js/questions.js の問題を使う）
  function toSavedText(questions, options) {
    return JSON.stringify({ v: 1, questions: Array.isArray(questions) ? questions : null, options: cleanOptions(options) });
  }

  // js/questions.js と置き換えられるファイルの中身を作る
  function toFileText(questions) {
    var lines = [
      '// 問題のデータ（編集画面から書き出したもの）。js フォルダの questions.js と置き換えて使う。',
      '//',
      '//   { text: "問題文", answer: 答え, source: "出典", year: 年 },',
      '//',
      '// ・answer は 0〜100 の整数。source と year は無ければ書かなくてよい',
      'window.QUIZ_QUESTIONS = ['
    ];
    questions.forEach(function (q) {
      var parts = ['text: ' + JSON.stringify(q.text), 'answer: ' + q.answer];
      if (typeof q.source === 'string' && q.source !== '') parts.push('source: ' + JSON.stringify(q.source));
      if (typeof q.year === 'number') parts.push('year: ' + q.year);
      lines.push('  { ' + parts.join(', ') + ' },');
    });
    lines.push('];');
    return lines.join('\n') + '\n';
  }

  // ---------- ブラウザーの保存場所 ----------

  function storage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (err) {
      console.warn('このブラウザーでは保存場所を使えません:', err);
      return null;
    }
  }

  function keyOf(slot) {
    return slot === 2 ? KEY + '.slot2' : KEY;
  }

  // いま選んでいる設定の番号（1 か 2。読めないときは 1）
  function currentSlot(store) {
    var s = store || storage();
    if (!s) return 1;
    try {
      return s.getItem(SLOT_KEY) === '2' ? 2 : 1;
    } catch (err) {
      console.warn('選んでいる設定を読めません:', err);
      return 1;
    }
  }

  // 設定を選ぶ。覚えられたら true
  function setSlot(slot, store) {
    var s = store || storage();
    if (!s) return false;
    try {
      s.setItem(SLOT_KEY, slot === 2 ? '2' : '1');
      return true;
    } catch (err) {
      console.warn('選んだ設定を覚えられません:', err);
      return false;
    }
  }

  // いま選んでいる設定の中身を読む
  function load(store) {
    var s = store || storage();
    if (!s) return parseSaved('');
    try {
      return parseSaved(s.getItem(keyOf(currentSlot(s))));
    } catch (err) {
      console.warn('保存した問題を読めません:', err);
      return parseSaved('');
    }
  }

  // 保存できたら true
  function save(questions, options, store) {
    var s = store || storage();
    if (!s) return false;
    try {
      s.setItem(keyOf(currentSlot(s)), toSavedText(questions, options));
      return true;
    } catch (err) {
      console.warn('保存できません:', err);
      return false;
    }
  }

  // 設定の一部だけを書き換える（問題はそのまま）
  function saveOptions(patch, store) {
    var cur = load(store);
    var merged = {};
    Object.keys(cur.options).forEach(function (k) { merged[k] = cur.options[k]; });
    Object.keys(patch || {}).forEach(function (k) { merged[k] = patch[k]; });
    return save(cur.questions, merged, store);
  }

  return {
    KEY: KEY,
    MAX_NAME: MAX_NAME,
    MAX_TEXT: MAX_TEXT,
    isEmptyRow: isEmptyRow,
    cleanRow: cleanRow,
    cleanRows: cleanRows,
    cleanOptions: cleanOptions,
    parseSaved: parseSaved,
    toSavedText: toSavedText,
    toFileText: toFileText,
    currentSlot: currentSlot,
    setSlot: setSlot,
    load: load,
    save: save,
    saveOptions: saveOptions
  };
});
