// @@@LICENSE
//
//      Copyright (c) 2026 Herman van Hazendonk <github.com@herrie.org>
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
// http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
// LICENSE@@@

// Tasks: a new task is stored once, however many saves arrive before the
// database has answered the first one with its _id.
"use strict";

const {describe, it} = require("node:test");
const assert = require("node:assert/strict");
const {usePage, plain} = require("../../../tests/harness/fixtures");

const TASK = "com.palm.task:1";
const LIST = {_kind: "com.palm.tasklist:1", _id: "groceries", name: "Groceries", position: 2000, visible: true, order: "position", show: "all"};

describe("Tasks saving a new task", () => {
	const page = usePage({app: "com.palm.app.tasks", now: "2026-11-03T10:00:00"});
	const luna = () => page.env.luna;
	const win = () => page.env.windows.find((w) => w.name === "tasks").window;
	const view = (kind) => Object.values(win().enyo.$).find((c) => c.kindName === kind);
	const tasksView = () => view("Tasks.TasksView");
	const stored = () => plain(luna().db.all(TASK));
	const subjects = () => stored().map((t) => t.subject).sort();
	// The puts that create a task, alone or as the put of a batch.
	const taskPuts = () => luna().callsTo("luna://com.palm.db/put")
		.filter((c) => c.payload.objects.some((o) => o._kind === TASK)).length;
	const rows = () => tasksView().$.rows.getControls().filter((r) => r.kindName === "Tasks.TaskRow");
	const unsaved = () => tasksView().tasks.filter((t) => !t._id);

	// Opens the Groceries list and starts a new task in it, typed but not
	// committed. Returns its row.
	async function newTask(subject) {
		luna().db.seed([LIST]);
		page.env.launch({});
		await page.env.settle();
		const main = view("Tasks.MainView");
		main.selectList(null, main.findList("groceries"));
		await page.env.settle();
		tasksView().addTask();
		await page.env.settle();
		const row = rows().find((r) => !r.task._id);
		assert.ok(row, "no row for the new task");
		type(row, subject);
		return row;
	}

	function type(row, subject) {
		row.$.subject.setValue(subject);
	}

	function enter(row) {
		const node = row.$.subject.hasNode().querySelector("input") || row.$.subject.hasNode();
		const w = node.ownerDocument.defaultView;
		node.dispatchEvent(new w.KeyboardEvent("keypress", {bubbles: true, cancelable: true, keyCode: 13, charCode: 13, which: 13}));
	}

	function blur(row) {
		row.subjectBlur();
	}

	it("stores one task for one Enter, and starts the next one", async () => {
		const row = await newTask("Milk");
		enter(row);
		await page.env.settle();

		assert.deepEqual(subjects(), ["Milk"]);
		assert.equal(taskPuts(), 1);
		assert.equal(unsaved().length, 1, "one new empty row");
	});

	it("stores one task when Enter comes twice before the first save has returned", async () => {
		const row = await newTask("Milk");
		enter(row);
		enter(row);
		await page.env.settle();

		assert.deepEqual(subjects(), ["Milk"]);
		assert.equal(taskPuts(), 1);
		assert.equal(tasksView().tasks.filter((t) => t._id).length, 1);
		assert.equal(unsaved().length, 1, "one new empty row");
		assert.equal(rows().length, 2);
	});

	it("starts one new task when Enter comes twice on a task that is already stored", async () => {
		const row = await newTask("Milk");
		blur(row);
		await page.env.settle();
		assert.equal(unsaved().length, 0);
		const saved = rows().find((r) => r.task._id);
		enter(saved);
		enter(saved);
		await page.env.settle();

		assert.deepEqual(subjects(), ["Milk"]);
		assert.equal(taskPuts(), 1);
		assert.equal(unsaved().length, 1, "one new empty row");
		assert.equal(rows().length, 2);
	});

	it("stores one task when the field loses focus before the save of Enter has returned", async () => {
		const row = await newTask("Milk");
		enter(row);
		blur(row);
		await page.env.settle();

		assert.deepEqual(subjects(), ["Milk"]);
		assert.equal(taskPuts(), 1);
		assert.equal(unsaved().length, 1, "one new empty row");
	});

	it("keeps what was typed after Enter, before its save has returned", async () => {
		const row = await newTask("Milk");
		enter(row);
		type(row, "Milk and eggs");
		blur(row);
		await page.env.settle();

		assert.deepEqual(subjects(), ["Milk and eggs"]);
		assert.equal(taskPuts(), 1);
		assert.equal(luna().callsTo("luna://com.palm.db/merge")
			.filter((c) => c.payload.objects.some((o) => o.subject === "Milk and eggs")).length, 1);
	});

	it("stores one task when it is completed before the save of Enter has returned, and keeps it completed", async () => {
		const row = await newTask("Milk");
		enter(row);
		tasksView().rowCompletedChange(row, row.task, true);
		await page.env.settle();

		assert.equal(taskPuts(), 1);
		assert.deepEqual(stored().map((t) => [t.subject, t.completed]), [["Milk", true]]);
	});

	it("stores one task when the details save it several times before it has an _id", async () => {
		await newTask("Milk");
		const details = view("Tasks.TaskDetails");
		const task = {subject: "Bread", notes: "", completed: false, priority: 2, dueDate: null, taskListId: "groceries", position: 5000};
		details.setTask(task);
		details.save();
		task.priority = 1;
		details.save();
		task.notes = "Whole grain";
		details.save();
		await page.env.settle();

		assert.equal(taskPuts(), 1);
		assert.deepEqual(stored().map((t) => [t.subject, t.priority, t.notes]), [["Bread", 1, "Whole grain"]]);
		assert.equal(task._id, stored()[0]._id);
	});

	it("tells every waiting save when the put fails, and can save again", async () => {
		await newTask("Milk");
		const db = tasksView().db;
		const task = {subject: "Bread", notes: "", completed: false, priority: 2, dueDate: null, taskListId: null, position: 5000};
		let fail = true;
		luna().on("luna://com.palm.db/put", (p, c) => fail ?
			{returnValue: false, errorCode: -3963, errorText: "db: quota exceeded"} : luna().db.handle(c.method, p));
		const answers = [];
		db.saveTask(task, (err) => answers.push(!!err));
		db.saveTask(task, (err) => answers.push(!!err));
		await page.env.settle();

		assert.deepEqual(answers, [true, true]);
		// The app logs the failed put, once: there was one put.
		assert.equal(page.env.errors.length, 1);
		assert.match(page.env.errors[0], /com\.palm\.db\/put failed/);
		page.env.errors.length = 0;
		assert.equal(task._id, undefined);
		assert.deepEqual(subjects(), []);

		fail = false;
		db.saveTask(task, (err) => answers.push(!!err));
		await page.env.settle();

		assert.deepEqual(answers, [true, true, false]);
		assert.deepEqual(subjects(), ["Bread"]);
	});
});
