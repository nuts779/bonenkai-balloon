// 問題と設定の編集画面。タイトルの「問題を編集」で開く。
// 保存先はこの PC のブラウザー（store.js）。保存したらページを読み直して、ゲームに反映する。
// 入力された文字は value と textContent だけで扱う（HTML として解釈させない）。
(function () {
  'use strict';

  var Store = window.QuizStore;
  function $(id) { return document.getElementById(id); }

  var el = {
    editor: $('editor'), status: $('ed-status'), rows: $('ed-rows'), total: $('ed-total'),
    teams: $('ed-teams'), name0: $('ed-name0'), name1: $('ed-name1'), count: $('ed-count'), shuffle: $('ed-shuffle'),
    save: $('ed-save'), cancel: $('ed-cancel'), add: $('ed-add'), exportBtn: $('ed-export'), reset: $('ed-reset')
  };
  var stage = $('viewport');
  var dirty = false;

  function setStatus(message, isError) {
    el.status.textContent = message;
    el.status.className = isError ? 'error' : '';
    if (message) el.status.scrollIntoView({ block: 'nearest' });
  }

  function markDirty() { dirty = true; }

  // ---------- 問題の行 ----------

  function field(tag, className, value, placeholder) {
    var node = document.createElement(tag);
    node.className = className;
    node.value = value == null ? '' : String(value);
    if (placeholder) node.placeholder = placeholder;
    node.addEventListener('input', function () { markDirty(); checkRows(); });
    return node;
  }

  function smallButton(label, title, onClick) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-small';
    b.textContent = label;
    b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function cell(tr, child, className) {
    var td = document.createElement('td');
    if (className) td.className = className;
    if (child) td.appendChild(child);
    tr.appendChild(td);
    return td;
  }

  function addRow(q) {
    var tr = document.createElement('tr');
    cell(tr, null, 'ed-no');
    var qCell = cell(tr, field('textarea', 'ed-text', q && q.text, '例: 〇〇のうち、△△の割合は約何%？（' + Store.MAX_TEXT + ' 文字まで）'));
    var note = document.createElement('div');
    note.className = 'ed-row-note';
    qCell.appendChild(note);
    var answer = field('input', 'ed-answer', q && q.answer);
    answer.type = 'text';
    answer.inputMode = 'numeric';
    answer.maxLength = 3;
    cell(tr, answer);
    cell(tr, field('input', 'ed-source', q && q.source, '調査の名前・発表元'));
    var year = field('input', 'ed-year', q && q.year);
    year.inputMode = 'numeric';
    year.maxLength = 4;
    cell(tr, year);

    var ops = cell(tr, null, 'ed-ops');
    ops.appendChild(smallButton('↑', '1つ上へ', function () {
      if (tr.previousElementSibling) { el.rows.insertBefore(tr, tr.previousElementSibling); markDirty(); checkRows(); }
    }));
    ops.appendChild(smallButton('↓', '1つ下へ', function () {
      if (tr.nextElementSibling) { el.rows.insertBefore(tr.nextElementSibling, tr); markDirty(); checkRows(); }
    }));
    ops.appendChild(smallButton('削除', 'この問題を消す', function () {
      tr.remove();
      markDirty();
      checkRows();
    }));
    el.rows.appendChild(tr);
    return tr;
  }

  function readRows() {
    return Array.prototype.map.call(el.rows.children, function (tr) {
      return {
        text: tr.querySelector('.ed-text').value,
        answer: tr.querySelector('.ed-answer').value,
        source: tr.querySelector('.ed-source').value,
        year: tr.querySelector('.ed-year').value
      };
    });
  }

  // 番号を振り直し、行ごとの書き間違いをその行の下に出す。点検の結果を返す
  function checkRows() {
    var result = Store.cleanRows(readRows());
    var errorByRow = {};
    result.errors.forEach(function (e) { errorByRow[e.row] = e.error; });
    Array.prototype.forEach.call(el.rows.children, function (tr, i) {
      tr.querySelector('.ed-no').textContent = String(i + 1);
      var message = errorByRow[i + 1] || '';
      tr.classList.toggle('bad', message !== '');
      tr.querySelector('.ed-row-note').textContent = message;
    });
    el.total.textContent = '（使える問題 ' + result.questions.length + ' 問）';
    return result;
  }

  // ---------- 設定 ----------

  function readOptions() {
    var count = parseInt(el.count.value, 10);
    return {
      questionsPerGame: count,
      shuffle: el.shuffle.value === 'shuffle',
      teams: el.teams.value === '1' ? 1 : 2,
      teamNames: [el.name0.value, el.name1.value]
    };
  }

  // 画面の中身を点検する。だめなら理由を出して null を返す
  function collect() {
    var result = checkRows();
    if (result.errors.length > 0) {
      setStatus('直すところがあります（' + result.errors.slice(0, 5).map(function (e) { return e.row + ' 番目'; }).join('・') +
        (result.errors.length > 5 ? ' ほか' : '') + '）。赤い行を確かめてください。', true);
      return null;
    }
    if (result.questions.length === 0) {
      setStatus('問題を1問以上入れてください。', true);
      return null;
    }
    var raw = readOptions();
    var options = Store.cleanOptions(raw);
    if (options.questionsPerGame == null) {
      setStatus('「1回に出す問題の数」は 1〜50 の数字で入れてください。', true);
      return null;
    }
    if (!options.teamNames) {
      setStatus('チームの名前を2つとも入れてください（' + Store.MAX_NAME + ' 文字まで）。', true);
      return null;
    }
    return { questions: result.questions, options: options };
  }

  // ---------- 開く・閉じる ----------

  function fill(questions, options) {
    el.rows.textContent = '';
    questions.forEach(addRow);
    if (questions.length === 0) addRow(null);
    el.teams.value = String(options.teams);
    el.name0.value = options.teamNames[0];
    el.name1.value = options.teamNames[1];
    el.count.value = String(options.questionsPerGame);
    el.shuffle.value = options.shuffle ? 'shuffle' : 'order';
    checkRows();
  }

  // いま選んでいる設定の、最初の問題のファイル名
  function fileName() {
    return window.QUIZ_CURRENT.slot === 2 ? 'questions2.js' : 'questions.js';
  }

  function open() {
    if (!el.editor.hidden) return;   // すでに開いているときは、書きかけを消さない
    var cur = window.QUIZ_CURRENT;
    fill(cur.questions, cur.options);
    document.getElementById('ed-title').textContent = '設定' + cur.slot + ' の問題と設定の編集';
    dirty = false;
    setStatus(cur.usingSaved
      ? '設定' + cur.slot + ' を編集しています（もう一方の設定は変わりません）。いまは、この画面で保存した問題を使っています。'
      : '設定' + cur.slot + ' を編集しています（もう一方の設定は変わりません）。いまは、js/' + fileName() + ' の問題を使っています。ここで保存すると、保存した問題が使われます。', false);
    document.body.classList.add('editing');
    stage.inert = true;   // 後ろのゲームのボタンに、Tab キーで届かないようにする
    el.editor.hidden = false;
    el.editor.scrollTop = 0;
  }

  function close() {
    el.editor.hidden = true;
    stage.inert = false;
    document.body.classList.remove('editing');
    dirty = false;
  }

  // ---------- ボタン ----------

  el.save.addEventListener('click', function () {
    var data = collect();
    if (!data) return;
    if (!Store.save(data.questions, data.options)) {
      setStatus('このブラウザーには保存できませんでした。「問題をファイルに書き出す」で書き出し、js フォルダの ' + fileName() + ' と置き換えてください。', true);
      return;
    }
    dirty = false;
    window.location.reload();   // 読み直して、ゲームに反映する
  });

  el.cancel.addEventListener('click', function () {
    if (dirty && !window.confirm('変更を保存せずに戻ります。よろしいですか？')) return;
    close();
  });

  el.add.addEventListener('click', function () {
    var tr = addRow(null);
    markDirty();
    checkRows();
    tr.querySelector('.ed-text').focus();
  });

  el.exportBtn.addEventListener('click', function () {
    var data = collect();
    if (!data) return;
    // 設定2 は questions2.js（変数の名前も 2 用）にして書き出す
    var fileText = Store.toFileText(data.questions);
    if (window.QUIZ_CURRENT.slot === 2) {
      fileText = fileText.replace('window.QUIZ_QUESTIONS = [', 'window.QUIZ_QUESTIONS_2 = [').replace('questions.js と置き換えて', 'questions2.js と置き換えて');
    }
    var blob = new Blob([fileText], { type: 'text/javascript;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    setStatus(fileName() + ' を書き出しました（ダウンロードのフォルダに入ります）。js フォルダの ' + fileName() + ' と置き換えると、ほかの PC でも同じ問題になります。', false);
  });

  el.reset.addEventListener('click', function () {
    if (!window.confirm('設定' + window.QUIZ_CURRENT.slot + ' に保存した問題と設定（チームの数・名前・問題の数・順番）を消して、js フォルダの ' + fileName() + ' と settings.js の内容に戻します。元に戻せません。よろしいですか？')) return;
    if (!Store.save(null, {})) {
      setStatus('保存した問題を消せませんでした。', true);
      return;
    }
    dirty = false;
    window.location.reload();
  });

  [el.teams, el.name0, el.name1, el.count, el.shuffle].forEach(function (node) {
    node.addEventListener('input', markDirty);
  });

  // 保存していない変更があるときは、ページを閉じる前に確かめる
  window.addEventListener('beforeunload', function (e) {
    if (!dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });

  window.QuizEditor = { open: open };
})();
