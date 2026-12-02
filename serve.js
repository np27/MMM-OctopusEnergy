#!/usr/bin/env node
/* MMM-OctopusEnergy
 *
 * Tiny static server for the preview. Run `npm run preview` from the module
 * directory and open http://localhost:8778/.
 */

var http = require("http");
var fs = require("fs");
var path = require("path");

var root = __dirname;
var port = Number(process.env.PORT) || 8778;

var types = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg"
};

http.createServer(function (request, response) {
	var rel = decodeURIComponent(request.url.split("?")[0]);
	if (rel === "/") {
		rel = "/preview/index.html";
	}

	var file = path.resolve(root, "." + rel);
	if (file !== root && !file.startsWith(root + path.sep)) {
		response.writeHead(403);
		response.end("forbidden");
		return;
	}

	fs.readFile(file, function (error, buffer) {
		if (error) {
			response.writeHead(404);
			response.end("not found");
			return;
		}

		response.writeHead(200, {
			"Content-Type": types[path.extname(file)] || "text/plain"
		});
		response.end(buffer);
	});
}).listen(port, "127.0.0.1", function () {
	console.log("MMM-OctopusEnergy preview: http://localhost:" + port + "/");
});
