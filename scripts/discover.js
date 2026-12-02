#!/usr/bin/env node
/* MMM-OctopusEnergy
 *
 * Lists the Octopus accounts and Home Mini / smart meter device IDs available
 * to the API key in config.json. Run this once during setup:
 *
 *   cd ~/MagicMirror/modules/MMM-OctopusEnergy
 *   npm run discover
 */

var fs = require("fs");
var path = require("path");

var API_URL = process.env.OCTOPUS_API_URL || "https://api.oegb-kraken.energy/v1/graphql/";
var TIMEOUT = 15000;

var TOKEN = "mutation ObtainToken($key: String!) {" +
	" obtainKrakenToken(input: { APIKey: $key }) { token }" +
	"}";

var VIEWER = "query Accounts {" +
	" viewer { accounts { ... on AccountType { number } } }" +
	"}";

var DISCOVER = "query Discover($accountNumber: String!) {" +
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
	"}";

function readConfig() {
	var file = path.join(__dirname, "..", "config.json");

	if (!fs.existsSync(file)) {
		throw new Error("config.json not found. Copy config.example.json to config.json and add your API key.");
	}

	return JSON.parse(fs.readFileSync(file, "utf8"));
}

function post(body, token) {
	var controller = new AbortController();
	var timer = setTimeout(function () {
		controller.abort();
	}, TIMEOUT);

	var headers = { "Content-Type": "application/json" };
	if (token) {
		headers.Authorization = "JWT " + token;
	}

	return fetch(API_URL, {
		method: "POST",
		headers: headers,
		body: JSON.stringify(body),
		signal: controller.signal
	}).then(function (response) {
		return response.text().then(function (text) {
			var json = JSON.parse(text);
			if (!response.ok) {
				throw new Error("HTTP " + response.status);
			}
			if (json.errors && json.errors.length > 0) {
				throw new Error(json.errors.map(function (entry) {
					return entry.extensions && entry.extensions.errorDescription
						? entry.extensions.errorDescription
						: entry.message;
				}).join("; "));
			}
			return json.data || {};
		});
	}).finally(function () {
		clearTimeout(timer);
	});
}

function gql(query, variables, token) {
	return post({ query: query, variables: variables || {} }, token);
}

function main() {
	var config = readConfig();
	var key = config.apiKey || process.env.OCTOPUS_API_KEY;

	if (!key || /replace_me/.test(key)) {
		throw new Error("Add your Octopus API key to config.json first.");
	}

	console.log("Account / device discovery\n");

	gql(TOKEN, { key: key }).then(function (data) {
		return gql(VIEWER, {}, data.obtainKrakenToken.token);
	}).then(function (data) {
		var accounts = ((data.viewer && data.viewer.accounts) || [])
			.map(function (entry) { return entry && entry.number; })
			.filter(Boolean);

		if (accounts.length === 0) {
			throw new Error("No accounts returned for this API key.");
		}

		return Promise.all(accounts.map(function (account) {
			return gql(DISCOVER, { accountNumber: account }).then(function (result) {
				return { account: account, details: result.account };
			});
		}));
	}).then(function (results) {
		results.forEach(function (result) {
			console.log("Account  " + result.account);

			var properties = (result.details && result.details.properties) || [];
			properties.forEach(function (property) {
				console.log("  Property " + (property.id || "?") +
					(property.address ? " · " + property.address : ""));
			});

			var agreements = (result.details && result.details.electricityAgreements) || [];
			agreements.forEach(function (agreement) {
				var point = agreement.meterPoint || {};
				console.log("  MPAN " + (point.mpan || "?") +
					(point.direction ? " · " + point.direction : ""));

				var meters = point.meters || [];
				meters.forEach(function (meter) {
					var devices = meter.smartDevices || [];
					devices.forEach(function (device) {
						if (device.deviceId) {
							console.log("    " + (device.type || "device") + " " +
								device.deviceId +
								(device.model ? " · " + device.model : "") +
								(device.status ? " · " + device.status : ""));
						}
					});
				});
			});
		});

		console.log("\nAdd the account number and, if you want to pin it, the deviceId to config.json.");
	}).catch(function (error) {
		console.error("Discovery failed: " + error.message);
		process.exitCode = 1;
	});
}

try {
	main();
} catch (error) {
	console.error("Discovery failed: " + error.message);
	process.exitCode = 1;
}
