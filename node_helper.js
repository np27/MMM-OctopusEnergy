/* MagicMirror²
 * Node Helper: MMM-OctopusEnergy
 *
 * Talks to the Octopus Energy Kraken GraphQL API, discovers the Home Mini's
 * smart meter and returns live demand, today's usage/cost and a 60-minute
 * series. The API key is read from config.json or the environment and never
 * leaves this process.
 */

var NodeHelper = require("node_helper");
var fs = require("fs");
var path = require("path");

var DEFAULT_API_URL = "https://api.oegb-kraken.energy/v1/graphql/";
var REQUEST_TIMEOUT = 15000;
var TOKEN_TTL = 45 * 60 * 1000;
var DISCOVERY_TTL = 24 * 60 * 60 * 1000;
var MIN_INTERVAL = 30000;
var LIVE_WINDOW_MIN = 65;
var CHART_MINUTES = 60;

var QUERIES = {
	token: "mutation ObtainToken($key: String!) {" +
		" obtainKrakenToken(input: { APIKey: $key }) {" +
		" token refreshToken refreshExpiresIn" +
		" }" +
		"}",

	viewer: "query Accounts {" +
		" viewer {" +
		" accounts { ... on AccountType { number } }" +
		" }" +
		"}",

	discover: "query Discover($accountNumber: String!) {" +
		" account(accountNumber: $accountNumber) {" +
		" number" +
		" properties { id address }" +
		" electricityAgreements(active: true) {" +
		" meterPoint {" +
		" mpan direction" +
		" meters(includeInactive: false) {" +
		" serialNumber" +
		" smartDevices { deviceId type model status }" +
		" }" +
		" }" +
		" }" +
		" }" +
		"}",

	telemetry: "query Telemetry($deviceId: String!, $start: DateTime, $end: DateTime, $grouping: TelemetryGrouping) {" +
		" smartMeterTelemetry(deviceId: $deviceId, start: $start, end: $end, grouping: $grouping) {" +
		" readAt demand consumption export consumptionDelta costDelta costDeltaWithTax" +
		" }" +
		"}",

	tariff: "query Tariff($accountNumber: String!) {" +
		" account(accountNumber: $accountNumber) {" +
		" electricityAgreements(active: true) {" +
		" validFrom validTo" +
		" meterPoint { mpan direction }" +
		" tariff {" +
		" ... on StandardTariff { standingCharge unitRate tariffCode productCode }" +
		" ... on DayNightTariff { standingCharge dayRate nightRate tariffCode productCode }" +
		" ... on ThreeRateTariff { standingCharge dayRate nightRate offPeakRate tariffCode productCode }" +
		" ... on FourRateEvTariff { standingCharge dayRate nightRate evDevicePeakRate evDeviceOffPeakRate tariffCode productCode }" +
		" ... on HalfHourlyTariff { standingCharge tariffCode productCode }" +
		" ... on PrepayTariff { standingCharge unitRate tariffCode productCode }" +
		" }" +
		" }" +
		" }" +
		"}"
};

module.exports = NodeHelper.create({

	start: function () {
		this.token = null;
		this.tokenAt = 0;
		this.busy = false;
		this.lastRequestAt = 0;

		this.identity = null;
		this.identityAt = 0;

		this.today = null;
		this.todayAt = 0;
		this.todayKey = null;

		this.tariff = null;
		this.tariffAt = 0;
		this.tariffFailedAt = 0;

		this.lastStats = null;
		this.lastError = null;
	},

	socketNotificationReceived: function (notification, payload) {
		if (notification === "OCTOPUS_REQUEST") {
			this.handle(payload || {});
		}
	},

	/* =====================================================
	 * Request flow
	 * ===================================================== */

	handle: function (payload) {
		var self = this;
		var cfg = this.readConfig(payload);

		if (!cfg.apiKey) {
			this.sendResult(null, "Add your Octopus API key to MMM-OctopusEnergy/config.json.");
			return;
		}

		if (this.busy) {
			return;
		}

		var now = Date.now();
		if (this.lastRequestAt && now - this.lastRequestAt < MIN_INTERVAL) {
			this.sendResult(this.lastStats, this.lastError);
			return;
		}

		this.busy = true;
		this.lastRequestAt = now;

		var clock = new Date(now);
		var midnight = localMidnight(cfg.timezone, clock);
		var dayKey = dateKey(cfg.timezone, clock);

		this.resolveIdentity(cfg)
			.then(function (identity) {
				var live = self.fetchTelemetry(
					cfg,
					identity.deviceId,
					new Date(now - LIVE_WINDOW_MIN * 60000),
					new Date(now),
					"ONE_MINUTE"
				);

				var today;
				if (self.today && self.todayKey === dayKey &&
					Date.now() - self.todayAt < cfg.todayInterval) {
					today = Promise.resolve(self.today);
				} else {
					today = self.fetchTelemetry(
						cfg,
						identity.deviceId,
						midnight,
						new Date(now),
						"HALF_HOURLY"
					).then(function (points) {
						self.today = points;
						self.todayAt = Date.now();
						self.todayKey = dayKey;
						return points;
					});
				}

				var tariff;
				if (cfg.standingChargePencePerDay != null) {
					tariff = Promise.resolve({
						standingCharge: cfg.standingChargePencePerDay
					});
				} else if (!identity.accountNumber) {
					tariff = Promise.resolve(self.tariff || null);
				} else if (self.tariff && Date.now() - self.tariffAt < cfg.tariffInterval) {
					tariff = Promise.resolve(self.tariff);
				} else if (self.tariffFailedAt &&
					Date.now() - self.tariffFailedAt < 15 * 60000) {
					/* Back off after a failure so a tariff outage does not eat
					 * into the telemetry rate limit. */
					tariff = Promise.resolve(self.tariff || null);
				} else {
					tariff = self.fetchTariff(cfg, identity.accountNumber)
						.then(function (value) {
							self.tariff = value;
							self.tariffAt = Date.now();
							self.tariffFailedAt = 0;
							return value;
						})
						.catch(function (error) {
							self.tariffFailedAt = Date.now();
							console.log("[MMM-OctopusEnergy] Tariff lookup failed: " +
								cleanError(error));
							return self.tariff || null;
						});
				}

				return Promise.allSettled([live, today, tariff]);
			})
			.then(function (settled) {
				if (settled[0].status === "rejected") {
					throw settled[0].reason;
				}

				if (settled[1].status === "rejected") {
					console.log("[MMM-OctopusEnergy] Today lookup failed: " +
						cleanError(settled[1].reason));
				}

				var live = settled[0].value;
				var today = settled[1].status === "fulfilled" ? settled[1].value : null;
				var tariff = settled[2].status === "fulfilled" ? settled[2].value : null;

				var stats = buildStats(live, today, tariff, cfg, Date.now());
				if (!stats) {
					throw new Error("No Home Mini readings returned.");
				}

				self.lastStats = stats;
				self.lastError = null;
				self.sendResult(stats, null);
			})
			.catch(function (error) {
				var message = cleanError(error);
				self.lastError = message;
				self.sendResult(self.lastStats, message);
			})
			.finally(function () {
				self.busy = false;
			});
	},

	sendResult: function (stats, error) {
		this.sendSocketNotification("OCTOPUS_RESULT", {
			stats: stats || null,
			error: error || null,
			updatedAt: Date.now()
		});
	},

	/* =====================================================
	 * Configuration
	 * ===================================================== */

	readConfig: function (payload) {
		var local = this.loadLocalConfig();
		var env = process.env;

		var standing = payload.standingChargePencePerDay;
		if (standing == null && local.standingChargePencePerDay != null) {
			standing = local.standingChargePencePerDay;
		}

		return {
			apiUrl: payload.apiUrl || local.apiUrl || env.OCTOPUS_API_URL || DEFAULT_API_URL,
			apiKey: local.apiKey || env.OCTOPUS_API_KEY || "",

			accountNumber: local.accountNumber || env.OCTOPUS_ACCOUNT_NUMBER ||
				payload.accountNumber || "",
			deviceId: local.deviceId || env.OCTOPUS_DEVICE_ID ||
				payload.deviceId || "",

			timezone: payload.timezone || local.timezone || "Europe/London",
			interval: Math.max(MIN_INTERVAL, Number(payload.interval) || 60000),
			todayInterval: Math.max(5 * 60000, Number(payload.todayInterval) || 10 * 60000),
			tariffInterval: Math.max(60 * 60000, Number(payload.tariffInterval) || 6 * 60 * 60 * 1000),
			staleAfter: Math.max(60000, Number(payload.staleAfter) || 10 * 60000),
			includeStandingCharge: payload.includeStandingCharge !== false,
			standingChargePencePerDay: toNumber(standing),
			baseLoadWindow: Math.max(10, Number(payload.baseLoadWindow) || 60)
		};
	},

	loadLocalConfig: function () {
		var file = path.join(__dirname, "config.json");

		try {
			if (fs.existsSync(file)) {
				return JSON.parse(fs.readFileSync(file, "utf8"));
			}
		} catch (error) {
			console.error("[MMM-OctopusEnergy] Could not read config.json: " + error.message);
		}

		return {};
	},

	/* =====================================================
	 * Identity and tariff
	 * ===================================================== */

	resolveIdentity: function (cfg) {
		var self = this;

		if (cfg.deviceId) {
			return Promise.resolve({
				accountNumber: cfg.accountNumber || null,
				deviceId: cfg.deviceId,
				mpan: null
			});
		}

		if (this.identity && Date.now() - this.identityAt < DISCOVERY_TTL &&
			(!cfg.accountNumber || this.identity.accountNumber === cfg.accountNumber)) {
			return Promise.resolve(this.identity);
		}

		var account = cfg.accountNumber
			? Promise.resolve(cfg.accountNumber)
			: this.gql(cfg, QUERIES.viewer, {}).then(function (data) {
				var accounts = (data.viewer && data.viewer.accounts) || [];
				var numbers = accounts
					.map(function (entry) { return entry && entry.number; })
					.filter(Boolean);

				if (numbers.length === 0) {
					throw new Error("No Octopus account found for this API key.");
				}

				return numbers[0];
			});

		return account.then(function (accountNumber) {
			return self.gql(cfg, QUERIES.discover, { accountNumber: accountNumber })
				.then(function (data) {
					var found = findDevice(data.account);
					if (!found) {
						throw new Error("No Home Mini or smart import meter found on this account.");
					}

					var identity = {
						accountNumber: accountNumber,
						deviceId: found.deviceId,
						mpan: found.mpan
					};

					self.identity = identity;
					self.identityAt = Date.now();

					console.log("[MMM-OctopusEnergy] Using account " + accountNumber +
						" and device " + maskDevice(found.deviceId));

					return identity;
				});
		});
	},

	fetchTariff: function (cfg, accountNumber) {
		return this.gql(cfg, QUERIES.tariff, { accountNumber: accountNumber })
			.then(function (data) {
				var agreements = (data.account && data.account.electricityAgreements) || [];

				for (var i = 0; i < agreements.length; i++) {
					var agreement = agreements[i] || {};
					var direction = agreement.meterPoint && agreement.meterPoint.direction;

					if (direction && direction !== "IMPORT") {
						continue;
					}

					var tariff = agreement.tariff;
					if (tariff && toNumber(tariff.standingCharge) != null) {
						return {
							standingCharge: Number(tariff.standingCharge),
							tariffCode: tariff.tariffCode || null,
							productCode: tariff.productCode || null
						};
					}
				}

				return null;
			});
	},

	/* =====================================================
	 * Telemetry
	 * ===================================================== */

	fetchTelemetry: function (cfg, deviceId, start, end, grouping) {
		return this.gql(cfg, QUERIES.telemetry, {
			deviceId: deviceId,
			start: start.toISOString(),
			end: end.toISOString(),
			grouping: grouping
		}).then(function (data) {
			return ((data && data.smartMeterTelemetry) || [])
				.map(normalisePoint)
				.filter(Boolean);
		});
	},

	/* =====================================================
	 * GraphQL transport
	 * ===================================================== */

	gql: function (cfg, query, variables, retried) {
		var self = this;

		return this.ensureToken(cfg).then(function (token) {
			return self.post(cfg.apiUrl, {
				query: query,
				variables: variables || {}
			}, token).then(function (body) {
				if (body.errors && body.errors.length > 0) {
					var auth = body.errors.some(function (entry) {
						return entry.extensions &&
							entry.extensions.errorType === "AUTHORIZATION";
					});

					if (auth && !retried) {
						self.token = null;
						self.tokenAt = 0;
						return self.gql(cfg, query, variables, true);
					}

					var error = new Error(graphqlMessage(body.errors));
					error.auth = auth;
					throw error;
				}

				return body.data || {};
			});
		});
	},

	ensureToken: function (cfg) {
		var self = this;

		if (this.token && Date.now() - this.tokenAt < TOKEN_TTL) {
			return Promise.resolve(this.token);
		}

		return this.post(cfg.apiUrl, {
			query: QUERIES.token,
			variables: { key: cfg.apiKey }
		}, null).then(function (body) {
			if (body.errors && body.errors.length > 0) {
				throw new Error(graphqlMessage(body.errors));
			}

			var payload = body.data && body.data.obtainKrakenToken;
			if (!payload || !payload.token) {
				throw new Error("Octopus did not return an access token.");
			}

			self.token = payload.token;
			self.tokenAt = Date.now();
			return payload.token;
		});
	},

	post: function (url, body, token) {
		var controller = new AbortController();
		var timer = setTimeout(function () {
			controller.abort();
		}, REQUEST_TIMEOUT);

		var headers = { "Content-Type": "application/json" };
		if (token) {
			headers.Authorization = "JWT " + token;
		}

		return fetch(url, {
			method: "POST",
			headers: headers,
			body: JSON.stringify(body),
			signal: controller.signal
		}).then(function (response) {
			return response.text().then(function (text) {
				var json = null;

				try {
					json = text ? JSON.parse(text) : {};
				} catch (error) {
					json = null;
				}

				if (!response.ok) {
					var message = json && json.errors
						? graphqlMessage(json.errors)
						: "Octopus HTTP " + response.status;
					throw new Error(message);
				}

				if (!json) {
					throw new Error("Octopus returned an invalid response.");
				}

				return json;
			});
		}).catch(function (error) {
			if (error && error.name === "AbortError") {
				throw new Error("Octopus request timed out.");
			}
			throw error;
		}).finally(function () {
			clearTimeout(timer);
		});
	}
});

/* =====================================================
 * Stats
 * ===================================================== */

function buildStats(live, today, tariff, cfg, nowMs) {
	var points = (live || [])
		.filter(function (point) { return point && isNum(point.ms); })
		.sort(function (a, b) { return a.ms - b.ms; });

	if (points.length === 0) {
		return null;
	}

	var latest = null;
	for (var i = points.length - 1; i >= 0; i--) {
		if (isNum(points[i].demand)) {
			latest = points[i];
			break;
		}
	}

	if (!latest) {
		return null;
	}

	var watts = latest.demand;
	var stale = nowMs - latest.ms > cfg.staleAfter;
	var exportNow = watts < -20;

	var windowMs = Math.max(10, cfg.baseLoadWindow) * 60000;
	var recent = points.filter(function (point) {
		return isNum(point.demand) && latest.ms - point.ms <= windowMs;
	});

	if (recent.length === 0) {
		recent = points.filter(function (point) { return isNum(point.demand); });
	}

	var baseWatts = quantile(recent.map(function (point) {
		return Math.max(0, point.demand);
	}), 0.1);

	var rate = effectiveRate(recent.slice(-30));
	if (rate == null) {
		/* Live reads sometimes arrive without a cost delta. Fall back to the
		 * last couple of hours of half-hourly billing data. */
		rate = effectiveRate((today || []).slice(-4));
	}

	var costPerHour = recentCostPerHour(points, latest);

	if (costPerHour == null && rate != null && isNum(watts)) {
		costPerHour = Math.abs(watts) / 1000 * rate / 100;
	}

	if (exportNow && costPerHour != null) {
		costPerHour = -Math.abs(costPerHour);
	}

	var baseAnnual = null;
	if (baseWatts != null && rate != null) {
		baseAnnual = baseWatts / 1000 * 8760 * rate / 100;
	}

	var todayStats = summariseToday(today, cfg, tariff, rate);

	return {
		readAt: latest.readAt,
		watts: watts,
		export: exportNow,
		stale: stale,
		costPerHour: costPerHour,
		effectiveRatePence: rate,
		baseWatts: baseWatts,
		baseAnnualCost: baseAnnual,
		chart: buildChart(points, latest.ms, CHART_MINUTES),
		todayKwh: todayStats.kwh,
		todayCost: todayStats.cost,
		todayEnergyCost: todayStats.energyCost,
		todayCostIncludesStanding: todayStats.includesStanding,
		standingChargePence: todayStats.standingCharge,
		peakWatts: todayStats.peakWatts,
		peakAt: todayStats.peakAt
	};
}

function summariseToday(points, cfg, tariff, fallbackRate) {
	var valid = (points || []).filter(function (point) {
		return point && isNum(point.ms);
	});

	var kwh = 0;
	var energyCost = 0;
	var hasEnergy = false;
	var hasCost = false;
	var peakWatts = null;
	var peakAt = null;

	valid.forEach(function (point) {
		if (isNum(point.consumptionDelta)) {
			kwh += point.consumptionDelta / 1000;
			hasEnergy = true;
		}

		if (isNum(point.costDeltaWithTax)) {
			energyCost += point.costDeltaWithTax / 100;
			hasCost = true;
		}

		if (isNum(point.demand) &&
			(peakWatts == null || point.demand > peakWatts)) {
			peakWatts = point.demand;
			peakAt = point.readAt;
		}
	});

	var standing = null;
	if (cfg.includeStandingCharge) {
		if (tariff && isNum(tariff.standingCharge)) {
			standing = Number(tariff.standingCharge);
		} else if (cfg.standingChargePencePerDay != null &&
			isNum(cfg.standingChargePencePerDay)) {
			standing = Number(cfg.standingChargePencePerDay);
		}
	}

	var cost = null;
	if (hasCost) {
		cost = energyCost;
	} else if (hasEnergy && fallbackRate != null) {
		cost = kwh * fallbackRate / 100;
	}

	if (cost != null && standing != null) {
		cost += standing / 100;
	}

	return {
		kwh: hasEnergy ? kwh : null,
		energyCost: hasCost ? energyCost : null,
		cost: cost,
		includesStanding: cost != null && standing != null,
		standingCharge: standing,
		peakWatts: peakWatts,
		peakAt: peakAt
	};
}

function recentCostPerHour(points, latest) {
	var recent = (points || []).filter(function (point) {
		return isNum(point.costDeltaWithTax) &&
			point.ms <= latest.ms &&
			latest.ms - point.ms <= 5 * 60000;
	});

	if (recent.length === 0) {
		return null;
	}

	var total = 0;
	recent.forEach(function (point) {
		total += point.costDeltaWithTax;
	});

	return total / recent.length * 60 / 100;
}

function effectiveRate(points) {
	var cost = 0;
	var kwh = 0;

	(points || []).forEach(function (point) {
		if (isNum(point.costDeltaWithTax) &&
			isNum(point.consumptionDelta) && point.consumptionDelta > 0) {
			cost += point.costDeltaWithTax;
			kwh += point.consumptionDelta / 1000;
		}
	});

	if (kwh <= 0.02) {
		return null;
	}

	var rate = cost / kwh;
	return rate > 1 && rate < 200 ? rate : null;
}

function buildChart(points, endMs, count) {
	var end = Math.floor(endMs / 60000) * 60000;
	var start = end - (count - 1) * 60000;
	var buckets = [];

	for (var i = 0; i < count; i++) {
		buckets.push({ sum: 0, n: 0 });
	}

	points.forEach(function (point) {
		if (!isNum(point.demand) || point.ms < start || point.ms > end + 59999) {
			return;
		}

		var index = Math.floor((point.ms - start) / 60000);
		index = Math.max(0, Math.min(count - 1, index));
		buckets[index].sum += point.demand;
		buckets[index].n += 1;
	});

	var values = [];
	var last = 0;

	buckets.forEach(function (bucket) {
		if (bucket.n > 0) {
			last = bucket.sum / bucket.n;
		}
		values.push(last);
	});

	return values;
}

/* =====================================================
 * Helpers
 * ===================================================== */

function findDevice(account) {
	if (!account) {
		return null;
	}

	var agreements = account.electricityAgreements || [];
	var fallback = null;

	for (var a = 0; a < agreements.length; a++) {
		var point = (agreements[a] && agreements[a].meterPoint) || {};

		if (point.direction && point.direction !== "IMPORT") {
			continue;
		}

		var meters = point.meters || [];
		for (var m = 0; m < meters.length; m++) {
			var devices = (meters[m] && meters[m].smartDevices) || [];

			for (var d = 0; d < devices.length; d++) {
				var device = devices[d] || {};
				if (!device.deviceId) {
					continue;
				}

				var found = {
					deviceId: device.deviceId,
					mpan: point.mpan || null
				};

				if (device.type === "ESME") {
					return found;
				}

				/* Only accept an untyped device as a fallback; never pick a gas
				 * meter (GSME) or an in-home display (IHD/CAD) by accident. */
				if (!device.type && !fallback) {
					fallback = found;
				}
			}
		}
	}

	return fallback;
}

function normalisePoint(point) {
	if (!point || !point.readAt) {
		return null;
	}

	var ms = new Date(point.readAt).getTime();
	if (!isFinite(ms)) {
		return null;
	}

	return {
		readAt: point.readAt,
		ms: ms,
		demand: toNumber(point.demand),
		consumption: toNumber(point.consumption),
		export: toNumber(point.export),
		consumptionDelta: toNumber(point.consumptionDelta),
		costDelta: toNumber(point.costDelta),
		costDeltaWithTax: toNumber(point.costDeltaWithTax)
	};
}

function quantile(values, q) {
	if (!values || values.length === 0) {
		return null;
	}

	var sorted = values.slice().sort(function (a, b) { return a - b; });
	var position = (sorted.length - 1) * q;
	var base = Math.floor(position);
	var rest = position - base;

	if (sorted[base + 1] !== undefined) {
		return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
	}

	return sorted[base];
}

function localMidnight(timezone, now) {
	var parts = zonedParts(now, timezone);
	var guess = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0);

	var offset = timezoneOffset(new Date(guess), timezone);
	var midnight = guess - offset;
	var corrected = timezoneOffset(new Date(midnight), timezone);

	if (corrected !== offset) {
		midnight = guess - corrected;
	}

	return new Date(midnight);
}

function timezoneOffset(date, timezone) {
	var parts = zonedParts(date, timezone);
	var asUtc = Date.UTC(
		parts.year,
		parts.month - 1,
		parts.day,
		parts.hour,
		parts.minute,
		parts.second
	);

	return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function zonedParts(date, timezone) {
	var formatter;

	try {
		formatter = new Intl.DateTimeFormat("en-GB", {
			timeZone: timezone || "Europe/London",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23"
		});
	} catch (error) {
		formatter = new Intl.DateTimeFormat("en-GB", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23"
		});
	}

	var output = {};
	formatter.formatToParts(date).forEach(function (part) {
		if (part.type !== "literal") {
			output[part.type] = part.value;
		}
	});

	return {
		year: Number(output.year),
		month: Number(output.month),
		day: Number(output.day),
		hour: Number(output.hour === "24" ? "0" : output.hour),
		minute: Number(output.minute),
		second: Number(output.second)
	};
}

function dateKey(timezone, date) {
	var parts = zonedParts(date, timezone);
	return parts.year + "-" +
		String(parts.month).padStart(2, "0") + "-" +
		String(parts.day).padStart(2, "0");
}

function isNum(value) {
	return typeof value === "number" && isFinite(value);
}

function toNumber(value) {
	if (value === null || value === undefined || value === "") {
		return null;
	}

	var number = Number(value);
	return isFinite(number) ? number : null;
}

function graphqlMessage(errors) {
	return errors.map(function (entry) {
		var extensions = entry.extensions || {};
		if (extensions.errorDescription) {
			return extensions.errorDescription;
		}
		return entry.message || "Unknown Octopus API error";
	}).join("; ");
}

function cleanError(error) {
	var message = error && error.message ? error.message : String(error || "");
	message = message.replace(/^Error:\s*/, "");

	if (/authentication failed|invalid api key|not authenticated|authorization/i.test(message)) {
		return "Octopus rejected the API key — check config.json.";
	}
	if (/timed out/i.test(message)) {
		return "Octopus did not respond in time.";
	}
	if (/fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(message)) {
		return "Could not reach the Octopus API.";
	}

	return message.slice(0, 180) || "Unknown Octopus API error.";
}

function maskDevice(deviceId) {
	var value = String(deviceId || "");
	if (value.length <= 10) {
		return value;
	}
	return value.slice(0, 4) + "…" + value.slice(-4);
}
