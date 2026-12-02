/* MagicMirror²
 * Module: MMM-OctopusEnergy
 *
 * Live Octopus Energy Home Mini usage and cost in one dashboard card,
 * matching the MMM-Fantasy-Premier-League / MMM-Hive panel style.
 *
 * The API key lives in config.json next to node_helper.js, never in this
 * frontend file. See README.md for setup.
 */

var OCTO_ICONS = {
	bolt: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
	calendar: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>',
	card: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/></svg>',
	plug: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v3a6 6 0 0 1-12 0V8Z"/></svg>',
	trend: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/></svg>',
	alert: '<svg class="octo-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>'
};

function octoNum(value) {
	return value !== null && value !== undefined && value !== "" && isFinite(Number(value));
}

Module.register("MMM-OctopusEnergy", {
	defaults: {
		/* Data */
		interval: 60 * 1000,
		retryInterval: 30 * 1000,
		timezone: "Europe/London",
		staleAfter: 10 * 60 * 1000,
		todayInterval: 10 * 60 * 1000,
		tariffInterval: 6 * 60 * 60 * 1000,
		includeStandingCharge: true,
		standingChargePencePerDay: null,
		baseLoadWindow: 60,

		/* Presentation */
		title: "Octopus Energy",
		showTitle: "auto",
		panel: true,
		showUpdated: true,
		showChart: true,
		showFooter: true,
		lowPowerWatts: 1000,
		highPowerWatts: 3000,
		veryHighPowerWatts: 5000,
		meterMaxWatts: 8000,

		/* Optional identity overrides, non-secret. config.json takes priority. */
		accountNumber: "",
		deviceId: ""
	},

	requiresVersion: "2.1.0",

	start: function () {
		this.stats = null;
		this.loaded = false;
		this.error = null;
		this.updatedAt = null;
		this.wasStale = false;
		this.el = null;

		console.log("Starting module: " + this.name);
		this.refresh();

		var self = this;
		this.tickTimer = setInterval(function () {
			self.tick();
		}, 5000);

		/* Fail safe: if node_helper never answers, show the error state
		 * instead of an endless skeleton. */
		this.firstResultTimer = setTimeout(function () {
			if (self.loaded) {
				return;
			}
			self.loaded = true;
			self.error = "No response from the Octopus helper. Check the " +
				"MagicMirror log and that Node 18+ is installed.";
			self.updateDom(300);
		}, 20000);
	},

	/* =====================================================
	 * Data
	 * ===================================================== */

	refresh: function () {
		var self = this;
		var cfg = this.config;

		clearTimeout(this.refreshTimer);

		this.sendSocketNotification("OCTOPUS_REQUEST", {
			interval: Math.max(30000, Number(cfg.interval) || 60000),
			staleAfter: Math.max(60000, Number(cfg.staleAfter) || 600000),
			todayInterval: Math.max(300000, Number(cfg.todayInterval) || 600000),
			tariffInterval: Math.max(3600000, Number(cfg.tariffInterval) || 21600000),
			timezone: cfg.timezone || "Europe/London",
			includeStandingCharge: cfg.includeStandingCharge !== false,
			standingChargePencePerDay: cfg.standingChargePencePerDay,
			baseLoadWindow: Number(cfg.baseLoadWindow) || 60,
			accountNumber: cfg.accountNumber || "",
			deviceId: cfg.deviceId || ""
		});

		var delay = this.error ? cfg.retryInterval : cfg.interval;
		this.refreshTimer = setTimeout(function () {
			self.refresh();
		}, Math.max(30000, Number(delay) || 60000));
	},

	socketNotificationReceived: function (notification, payload) {
		if (notification !== "OCTOPUS_RESULT") {
			return;
		}

		clearTimeout(this.firstResultTimer);

		if (payload && payload.stats) {
			this.stats = payload.stats;
		}

		this.error = payload && payload.error ? payload.error : null;
		this.updatedAt = payload && payload.updatedAt ? payload.updatedAt : Date.now();
		this.loaded = true;
		this.updateDom(300);

		if (this.error) {
			var self = this;
			clearTimeout(this.refreshTimer);
			this.refreshTimer = setTimeout(function () {
				self.refresh();
			}, Math.max(30000, Number(this.config.retryInterval) || 30000));
		}
	},

	tick: function () {
		if (!this.el || !this.stats) {
			return;
		}

		var updated = this.el.querySelector(".octo-updated");
		if (updated && this.stats.readAt) {
			updated.textContent = this.octoAgo(this.stats.readAt);
		}

		var stale = this.octoStale();
		if (stale !== this.wasStale) {
			this.wasStale = stale;
			this.updateDom(0);
		}
	},

	/* =====================================================
	 * Rendering
	 * ===================================================== */

	getStyles: function () {
		return ["MMM-OctopusEnergy.css"];
	},

	getDom: function () {
		var cfg = this.config;
		var stats = this.stats;
		var stale = this.octoStale();
		var state = stats ? this.octoLevel(stats) : "";

		var wrapper = document.createElement("div");
		wrapper.className = "mmm-octo" +
			(cfg.panel === false ? " mmm-octo--plain" : "");

		if (stale) {
			wrapper.className += " octo--stale";
		}
		if (state) {
			wrapper.className += " octo--" + state;
		}

		this.el = wrapper;
		this.wasStale = stale;

		var panel = document.createElement("div");
		panel.className = "octo-panel";
		wrapper.appendChild(panel);

		panel.appendChild(this.octoHeader(stats, stale));

		if (!this.loaded) {
			panel.appendChild(this.octoSkeleton());
			return wrapper;
		}

		if (!stats) {
			panel.appendChild(this.octoErrorState(
				this.error || "Waiting for the first Home Mini reading."
			));
			return wrapper;
		}

		var alert = this.octoAlert(stats, stale);
		if (alert) {
			panel.appendChild(alert);
		}

		panel.appendChild(this.octoHero(stats, stale));
		panel.appendChild(this.octoMeter(stats));
		panel.appendChild(this.octoGrid(stats, stale));

		if (cfg.showChart !== false) {
			var chart = this.octoChart(stats, stale);
			if (chart) {
				panel.appendChild(chart);
			}
		}

		if (cfg.showFooter !== false) {
			panel.appendChild(this.octoFooter(stats, stale));
		}

		return wrapper;
	},

	octoHeader: function (stats, stale) {
		var cfg = this.config;
		var head = document.createElement("div");
		head.className = "octo-head";

		var icon = document.createElement("span");
		icon.className = "octo-head-icon";
		icon.innerHTML = OCTO_ICONS.bolt;
		head.appendChild(icon);

		var text = document.createElement("div");
		text.className = "octo-head-text";

		if (this.octoTitleVisible()) {
			var title = document.createElement("div");
			title.className = "octo-title";
			title.textContent = cfg.title || "Octopus Energy";
			text.appendChild(title);
		}

		var sub = document.createElement("div");
		sub.className = "octo-subtitle";
		if (!stats) {
			sub.textContent = this.error ? "Home Mini · unavailable" : "Home Mini · connecting";
		} else if (stale) {
			sub.textContent = "Home Mini · last reading";
		} else {
			sub.textContent = "Home Mini · live usage";
		}
		text.appendChild(sub);

		head.appendChild(text);

		var meta = document.createElement("div");
		meta.className = "octo-meta";

		if (stats) {
			var pill = document.createElement("span");
			pill.className = "octo-live-pill";

			var dot = document.createElement("span");
			dot.className = "octo-live-dot";
			pill.appendChild(dot);

			var label = document.createElement("span");
			label.textContent = stale ? "OFFLINE" : (stats.export ? "EXPORT" : "LIVE");
			pill.appendChild(label);

			meta.appendChild(pill);
		}

		if (stats && cfg.showUpdated !== false && stats.readAt) {
			var updated = document.createElement("span");
			updated.className = "octo-updated";
			updated.textContent = this.octoAgo(stats.readAt);
			meta.appendChild(updated);
		}

		if (meta.childNodes.length > 0) {
			head.appendChild(meta);
		}

		return head;
	},

	octoHero: function (stats, stale) {
		var hero = document.createElement("div");
		hero.className = "octo-hero";

		var main = document.createElement("div");
		main.className = "octo-hero-main";

		var power = this.octoPower(stats.watts);
		var powerEl = document.createElement("div");
		powerEl.className = "octo-power";
		powerEl.appendChild(document.createTextNode(power.value));

		if (power.unit) {
			var unit = document.createElement("span");
			unit.className = "octo-power-unit";
			unit.textContent = power.unit;
			powerEl.appendChild(unit);
		}

		main.appendChild(powerEl);

		var powerLabel = document.createElement("div");
		powerLabel.className = "octo-power-label";
		powerLabel.textContent = this.octoPowerLabel(stats, stale);
		main.appendChild(powerLabel);
		hero.appendChild(main);

		var cost = document.createElement("div");
		cost.className = "octo-cost";

		var costValue = document.createElement("div");
		costValue.className = "octo-cost-value";
		costValue.appendChild(document.createTextNode(this.octoMoney(stats.costPerHour)));

		var perHour = document.createElement("span");
		perHour.textContent = "/h";
		costValue.appendChild(perHour);
		cost.appendChild(costValue);

		var costLabel = document.createElement("div");
		costLabel.className = "octo-cost-label";
		costLabel.textContent = stats.export
			? "export credit"
			: (stale ? "at last reading" : "at current usage");
		cost.appendChild(costLabel);

		hero.appendChild(cost);
		return hero;
	},

	octoMeter: function (stats) {
		var meter = document.createElement("div");
		meter.className = "octo-meter";

		var fill = document.createElement("span");
		fill.className = "octo-meter-fill";

		var max = Number(this.config.meterMaxWatts) || 8000;
		var level = octoNum(stats.watts) ? Math.abs(stats.watts) / max * 100 : 0;
		level = Math.max(0, Math.min(100, level));
		fill.style.setProperty("--octo-level", level + "%");

		meter.appendChild(fill);
		return meter;
	},

	octoGrid: function (stats, stale) {
		var grid = document.createElement("div");
		grid.className = "octo-grid";

		grid.appendChild(this.octoTile(
			"today",
			"calendar",
			"Today",
			this.octoKwh(stats.todayKwh),
			stats.todayKwh == null ? "" : "kWh",
			"since midnight"
		));

		grid.appendChild(this.octoTile(
			"cost",
			"card",
			"Today cost",
			this.octoMoney(stats.todayCost),
			"",
			stats.todayCostIncludesStanding ? "incl. standing" : "energy only"
		));

		grid.appendChild(this.octoTile(
			"base",
			"plug",
			"Base load",
			octoNum(stats.baseWatts) ? String(Math.round(stats.baseWatts)) : "—",
			octoNum(stats.baseWatts) ? "W" : "",
			octoNum(stats.baseAnnualCost)
				? "£" + Math.round(stats.baseAnnualCost) + " / yr"
				: "always-on"
		));

		grid.appendChild(this.octoTile(
			"peak",
			"trend",
			"Peak",
			octoNum(stats.peakWatts) ? (stats.peakWatts / 1000).toFixed(1) : "—",
			octoNum(stats.peakWatts) ? "kW" : "",
			stats.peakAt ? "at " + this.octoClock(stats.peakAt) : (stale ? "last reading" : "today")
		));

		return grid;
	},

	octoTile: function (kind, iconName, label, value, unit, note) {
		var tile = document.createElement("article");
		tile.className = "octo-tile octo-tile--" + kind;

		var icon = document.createElement("span");
		icon.className = "octo-tile-icon";
		icon.innerHTML = OCTO_ICONS[iconName] || OCTO_ICONS.bolt;
		tile.appendChild(icon);

		var labelEl = document.createElement("span");
		labelEl.className = "octo-label";
		labelEl.textContent = label;
		tile.appendChild(labelEl);

		var valueEl = document.createElement("span");
		valueEl.className = "octo-tile-value";
		valueEl.appendChild(document.createTextNode(value));

		if (unit) {
			var unitEl = document.createElement("span");
			unitEl.className = "octo-unit";
			unitEl.textContent = unit;
			valueEl.appendChild(unitEl);
		}

		tile.appendChild(valueEl);

		var noteEl = document.createElement("span");
		noteEl.className = "octo-note";
		noteEl.textContent = note || "";
		tile.appendChild(noteEl);

		return tile;
	},

	octoChart: function (stats, stale) {
		var values = Array.isArray(stats.chart) ? stats.chart.slice() : [];
		if (values.length < 2) {
			return null;
		}

		values = values.map(function (watts) {
			var n = Number(watts);
			if (!isFinite(n)) {
				return 0;
			}
			return stats.export ? Math.abs(n) : Math.max(0, n);
		});

		var chart = document.createElement("div");
		chart.className = "octo-chart";

		var head = document.createElement("div");
		head.className = "octo-chart-head";

		var title = document.createElement("span");
		title.textContent = "Last 60 minutes";
		head.appendChild(title);

		var now = document.createElement("span");
		now.className = "octo-chart-now";
		var power = this.octoPower(stats.watts);
		now.textContent = power.value + (power.unit ? " " + power.unit : "") +
			(stats.export ? " export" : "") +
			(stale ? " at " + this.octoClock(stats.readAt) : " now");
		head.appendChild(now);
		chart.appendChild(head);

		chart.appendChild(this.octoSvg(values));
		return chart;
	},

	octoSvg: function (values) {
		var w = 568;
		var h = 58;
		var pad = 3;
		var ns = "http://www.w3.org/2000/svg";

		var min = Math.min.apply(null, values);
		var max = Math.max.apply(null, values);
		var span = Math.max(max - min, 0.1);

		var points = values.map(function (value, index) {
			return [
				pad + index * (w - pad * 2) / (values.length - 1),
				h - pad - ((value - min) / span) * (h - pad * 2)
			];
		});

		var pairs = points.map(function (point) {
			return point[0].toFixed(1) + "," + point[1].toFixed(1);
		});

		var linePoints = pairs.join(" ");
		var pathPoints = pairs.join(" L ");

		var area = "M " + points[0][0].toFixed(1) + "," + h +
			" L " + pathPoints +
			" L " + points[points.length - 1][0].toFixed(1) + "," + h + " Z";

		var svg = document.createElementNS(ns, "svg");
		svg.setAttribute("class", "octo-chart-svg");
		svg.setAttribute("viewBox", "0 0 " + w + " " + h);
		svg.setAttribute("preserveAspectRatio", "none");
		svg.setAttribute("aria-hidden", "true");

		[0.25, 0.5, 0.75].forEach(function (fraction) {
			var line = document.createElementNS(ns, "line");
			line.setAttribute("class", "octo-chart-grid");
			line.setAttribute("x1", "0");
			line.setAttribute("y1", (h * fraction).toFixed(1));
			line.setAttribute("x2", String(w));
			line.setAttribute("y2", (h * fraction).toFixed(1));
			svg.appendChild(line);
		});

		var nowLine = document.createElementNS(ns, "line");
		nowLine.setAttribute("class", "octo-chart-nowline");
		nowLine.setAttribute("x1", String(w - pad));
		nowLine.setAttribute("y1", "0");
		nowLine.setAttribute("x2", String(w - pad));
		nowLine.setAttribute("y2", String(h));
		svg.appendChild(nowLine);

		var areaEl = document.createElementNS(ns, "path");
		areaEl.setAttribute("class", "octo-chart-area");
		areaEl.setAttribute("d", area);
		svg.appendChild(areaEl);

		var lineEl = document.createElementNS(ns, "polyline");
		lineEl.setAttribute("class", "octo-chart-line");
		lineEl.setAttribute("points", linePoints);
		svg.appendChild(lineEl);

		var last = points[points.length - 1];
		var dot = document.createElementNS(ns, "circle");
		dot.setAttribute("class", "octo-chart-dot");
		dot.setAttribute("cx", last[0].toFixed(1));
		dot.setAttribute("cy", last[1].toFixed(1));
		dot.setAttribute("r", "2.6");
		svg.appendChild(dot);

		return svg;
	},

	octoFooter: function (stats, stale) {
		var foot = document.createElement("div");
		foot.className = "octo-foot";

		var credit = document.createElement("span");
		credit.className = "octo-credit";

		var dot = document.createElement("span");
		dot.className = "octo-credit-dot";
		credit.appendChild(dot);

		var strong = document.createElement("strong");
		strong.textContent = "Home Mini";
		credit.appendChild(strong);

		var sep = document.createElement("span");
		sep.className = "octo-sep";
		sep.textContent = "·";
		credit.appendChild(sep);

		var state = document.createElement("span");
		state.textContent = stale ? "last reading" : "live data";
		credit.appendChild(state);

		foot.appendChild(credit);

		var source = document.createElement("span");
		source.className = "octo-source";
		source.textContent = "Octopus Energy";
		foot.appendChild(source);

		return foot;
	},

	octoAlert: function (stats, stale) {
		var message = null;

		if (stale) {
			message = "Home Mini offline — showing the last reading from " +
				this.octoClock(stats.readAt) + ".";
		} else if (this.error) {
			message = "Couldn't refresh from Octopus — showing the last reading.";
		}

		if (!message) {
			return null;
		}

		var alert = document.createElement("div");
		alert.className = "octo-alert";

		var icon = document.createElement("span");
		icon.className = "octo-alert-icon";
		icon.innerHTML = OCTO_ICONS.alert;
		alert.appendChild(icon);

		var text = document.createElement("span");
		text.textContent = message;
		alert.appendChild(text);

		return alert;
	},

	octoErrorState: function (message) {
		var state = document.createElement("div");
		state.className = "octo-state octo-state--error";

		var icon = document.createElement("span");
		icon.innerHTML = OCTO_ICONS.alert;
		state.appendChild(icon);

		var body = document.createElement("div");
		body.className = "octo-state-body";

		var title = document.createElement("div");
		title.className = "octo-state-title";
		title.textContent = "Octopus data unavailable";
		body.appendChild(title);

		var text = document.createElement("div");
		text.className = "octo-state-sub";
		text.textContent = message;
		body.appendChild(text);

		state.appendChild(body);
		return state;
	},

	octoSkeleton: function () {
		var box = document.createElement("div");
		box.className = "octo-skeleton";

		var hero = document.createElement("div");
		hero.className = "octo-sk-hero";

		var power = document.createElement("span");
		power.className = "octo-bar octo-bar--power";
		hero.appendChild(power);

		var cost = document.createElement("span");
		cost.className = "octo-bar octo-bar--cost";
		hero.appendChild(cost);

		box.appendChild(hero);

		var meter = document.createElement("div");
		meter.className = "octo-bar octo-bar--meter";
		box.appendChild(meter);

		var grid = document.createElement("div");
		grid.className = "octo-grid octo-sk-grid";

		for (var i = 0; i < 4; i++) {
			var tile = document.createElement("div");
			tile.className = "octo-tile octo-sk-tile";

			var label = document.createElement("span");
			label.className = "octo-bar octo-bar--label";
			tile.appendChild(label);

			var value = document.createElement("span");
			value.className = "octo-bar octo-bar--value";
			tile.appendChild(value);

			var note = document.createElement("span");
			note.className = "octo-bar octo-bar--note";
			tile.appendChild(note);

			grid.appendChild(tile);
		}
		box.appendChild(grid);

		var chart = document.createElement("div");
		chart.className = "octo-bar octo-bar--chart";
		box.appendChild(chart);

		return box;
	},

	/* =====================================================
	 * Formatting
	 * ===================================================== */

	octoTitleVisible: function () {
		if (this.config.showTitle === "auto") {
			return !(this.data && this.data.header);
		}
		return this.config.showTitle !== false;
	},

	octoStale: function () {
		if (!this.stats || !this.stats.readAt) {
			return false;
		}
		if (this.stats.stale) {
			return true;
		}

		var ms = Date.now() - new Date(this.stats.readAt).getTime();
		var limit = Math.max(60000, Number(this.config.staleAfter) || 600000);
		return isFinite(ms) && ms > limit;
	},

	octoLevel: function (stats) {
		if (stats.export) {
			return "export";
		}

		if (!octoNum(stats.watts)) {
			return "";
		}

		var watts = Number(stats.watts);
		if (watts >= (Number(this.config.veryHighPowerWatts) || 5000)) {
			return "very-high";
		}
		if (watts >= (Number(this.config.highPowerWatts) || 3000)) {
			return "high";
		}
		return "";
	},

	octoPower: function (watts) {
		if (!octoNum(watts)) {
			return { value: "—", unit: "" };
		}

		var value = Number(watts);
		var abs = Math.abs(value);
		var low = Number(this.config.lowPowerWatts) || 1000;

		if (abs < low) {
			return { value: String(Math.round(abs)), unit: "W" };
		}

		return { value: (abs / 1000).toFixed(1), unit: "kW" };
	},

	octoPowerLabel: function (stats, stale) {
		if (stale) {
			return "Last reading";
		}
		if (stats.export) {
			return "Exporting now";
		}

		var watts = Number(stats.watts);
		if (isFinite(watts)) {
			if (watts >= (Number(this.config.veryHighPowerWatts) || 5000)) {
				return "Using now · very high";
			}
			if (watts >= (Number(this.config.highPowerWatts) || 3000)) {
				return "Using now · high";
			}
		}

		return "Using now";
	},

	octoMoney: function (value) {
		if (!octoNum(value)) {
			return "—";
		}

		var n = Number(value);

		var abs = Math.abs(n);
		if (abs > 0 && abs < 0.005) {
			return "<£0.01";
		}

		return "£" + abs.toFixed(2);
	},

	octoKwh: function (value) {
		if (!octoNum(value)) {
			return "—";
		}

		var n = Number(value);
		if (n > 0 && n < 0.05) {
			return "<0.1";
		}
		if (n >= 10) {
			return String(Math.round(n));
		}
		return n.toFixed(1);
	},

	octoAgo: function (iso) {
		var ms = Date.now() - new Date(iso).getTime();
		if (!isFinite(ms) || ms < 0) {
			ms = 0;
		}

		var seconds = Math.round(ms / 1000);
		if (seconds < 60) {
			return seconds + "s ago";
		}

		var minutes = Math.round(seconds / 60);
		if (minutes < 60) {
			return minutes + "m ago";
		}

		return Math.round(minutes / 60) + "h ago";
	},

	octoClock: function (iso) {
		var date = new Date(iso);
		if (!isFinite(date.getTime())) {
			return "--:--";
		}

		try {
			return new Intl.DateTimeFormat("en-GB", {
				timeZone: this.config.timezone || "Europe/London",
				hour: "2-digit",
				minute: "2-digit",
				hourCycle: "h23"
			}).format(date);
		} catch (error) {
			return String(date.getHours()).padStart(2, "0") + ":" +
				String(date.getMinutes()).padStart(2, "0");
		}
	}
});
