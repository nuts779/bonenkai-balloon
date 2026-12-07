// ルールの計算だけを置く（画面には触らない）。ブラウザーでは window.QuizRules、Node では require で使う。
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.QuizRules = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_PERCENT = 100;

  // 入力欄の文字に数字を1つ足す。3桁まで・100 以下・先頭の 0 は置き換える。足せないときは元のまま返す
  function appendDigit(current, digit) {
    var cur = String(current == null ? '' : current);
    var d = String(digit);
    if (!/^\d$/.test(d)) return cur;
    var next = cur === '0' ? d : cur + d;
    if (next.length > 3 || parseInt(next, 10) > MAX_PERCENT) return cur;
    return next;
  }

  // 入力された文字を予想の数字にする。空・数字以外・100 超は ok: false
  function parseGuess(text) {
    var s = String(text == null ? '' : text).trim();
    if (!/^\d{1,3}$/.test(s)) return { ok: false, value: null };
    var n = parseInt(s, 10);
    if (n > MAX_PERCENT) return { ok: false, value: null };
    return { ok: true, value: n };
  }

  function isValidQuestion(q) {
    return !!q && typeof q.text === 'string' && q.text.trim() !== '' &&
      typeof q.answer === 'number' && Number.isInteger(q.answer) &&
      q.answer >= 0 && q.answer <= MAX_PERCENT;
  }

  // 使える問題だけを残す（問題文が空・答えが 0〜100 の整数でないものは外す）
  function validQuestions(list) {
    return Array.isArray(list) ? list.filter(isValidQuestion) : [];
  }

  // 同じ問題文の行は、最初の1行だけ残す（1回のゲームに同じ問題が2回出ないように）
  function uniqueByText(list) {
    var seen = {};
    return list.filter(function (q) {
      var key = 'q:' + q.text.trim();
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
  }

  function hasSource(q) {
    return !!q && typeof q.source === 'string' && q.source.trim() !== '';
  }

  // 重ならないように count 問を選ぶ。問題が足りなければ、あるだけ返す
  function pickQuestions(list, count, rng) {
    var random = typeof rng === 'function' ? rng : Math.random;
    var pool = list.slice();
    for (var i = pool.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1));
      var tmp = pool[i];
      pool[i] = pool[j];
      pool[j] = tmp;
    }
    return pool.slice(0, Math.max(0, count));
  }

  // 1問の判定。ぴったりなら bonus を足し、外したら誤差の数だけ減らす（0 より下にはしない）
  function judge(points, guess, answer, bonus) {
    var diff = Math.abs(guess - answer);
    if (diff === 0) {
      return { diff: 0, perfect: true, change: bonus, points: points + bonus };
    }
    var lost = Math.min(diff, points);
    return { diff: diff, perfect: false, change: -lost, points: points - lost };
  }

  function isOut(points) {
    return points <= 0;
  }

  // 終わり方を決める。points はチームごとの残りの数（1チームなら1つ）。
  //   over … 全チームの風船がすべて割れた / clear … 1チームで風船が残った
  //   draw … 2チームで同じ数 / win … 残りの多いチームの勝ち（winner は何番目か）
  function outcome(points) {
    var outs = points.filter(isOut).length;
    if (outs === points.length) return { type: 'over' };
    if (points.length === 1) return { type: 'clear' };
    if (points[0] === points[1]) return { type: 'draw' };
    return { type: 'win', winner: points[0] > points[1] ? 0 : 1 };
  }

  // 残りの多さ。背景を変えるのに使う（最初の数に対する割合で決める）。
  //   over … 最初より増えた（とても高い空） / high … 75% より多い（雲の上）
  //   mid … 40% より多い（山） / low … 40% 以下（夕焼けの町）
  // 最初が 100 個なら、101 以上 / 76〜100 / 41〜75 / 0〜40
  function level(points, startPoints) {
    var ratio = startPoints > 0 ? points / startPoints : 0;
    if (ratio > 1) return 'over';
    if (ratio > 0.75) return 'high';
    if (ratio > 0.4) return 'mid';
    return 'low';
  }

  // 最初の持ち点を min〜max に収める。数字でなければ fallback
  function clampStart(value, min, max, fallback) {
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  // 正解発表の棒の動き。[{ to: 何%まで, ms: 何ミリ秒かけて }] を順に返す。
  // ふつうは total かけて 50〜93% のどこかまでじわじわ伸び、最後に 0.1〜0.5 秒で正解へ動く。
  // 予想が 75 以上のときは半分の確率で、いったん 100% まで伸びてから戻る（じらす動き）。
  function revealPlan(guess, answer, total, rng) {
    var random = typeof rng === 'function' ? rng : Math.random;
    var snap = (1 + Math.floor(random() * 5)) * 100;
    if (random() < 0.5 && guess > 74) {
      var back = Math.round(total * (2 + random() * 6) / 13);
      return [
        { to: 100, ms: total - back },
        { to: Math.round(6.5 + random() * 87), ms: back },
        { to: answer, ms: snap }
      ];
    }
    return [
      { to: Math.round(50 + random() * 43.5), ms: total },
      { to: answer, ms: snap }
    ];
  }

  // 1個消すごとの間（ミリ秒）。誤差が大きいほど速い
  function popInterval(diff) {
    if (diff >= 50) return 35;
    if (diff >= 30) return 70;
    if (diff >= 10) return 130;
    return 240;
  }

  return {
    MAX_PERCENT: MAX_PERCENT,
    revealPlan: revealPlan,
    popInterval: popInterval,
    appendDigit: appendDigit,
    parseGuess: parseGuess,
    isValidQuestion: isValidQuestion,
    validQuestions: validQuestions,
    uniqueByText: uniqueByText,
    hasSource: hasSource,
    pickQuestions: pickQuestions,
    judge: judge,
    isOut: isOut,
    outcome: outcome,
    level: level,
    clampStart: clampStart
  };
});
