const allowedOrigins = [
  "http://localhost:3000",
  "http://localhost:5000",
  "https://localhost:3000",
  "https://truesendr.com",
  "https://truesendr-ui.vercel.app",
  "https://77fd70c33625.ngrok-free.app",
  "https://13.218.96.234:5000",
  "https://truenotsendr.com",
  "https://truesendr007.netlify.app",
  "https://app.demandmediaglobal.com",
  "https://api.demandmediaglobal.com",
  "https://trueblaster.netlify.app",
];

const corsOptions = {
  origin: function (origin, callback) {
    let backendOrigin;
    try { backendOrigin = new URL(process.env.PUBLIC_API_URL).origin; } catch { }
    // A recipient submits the confirmation form from the API origin itself.
    if (!origin || allowedOrigins.includes(origin) || origin === backendOrigin) {
      callback(null, true);
    } else {
      console.error("⛔ CORS blocked origin:", origin);
      const error = new Error("Not allowed by CORS");
      error.status = 403;
      callback(error);
    }
  },
  credentials: true,
  allowedHeaders: ["Content-Type", "Authorization", "ngrok-skip-browser-warning"],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
};

// Sandboxed browser/email flows may submit an unsubscribe form with an opaque origin.
// Allow only this public route to validate its signed token; do not grant CORS access.
module.exports = function corsForRequest(req, callback) {
  const opaqueUnsubscribe = req.headers.origin === "null" &&
    ["GET", "POST"].includes(req.method) &&
    /^\/api\/campaign\/track-unsubscribe\/?$/.test(req.path);
  // Images and link navigation from webmail are public, token-validated requests.
  const publicTracking = ["GET", "HEAD"].includes(req.method) && /^\/api\/campaign\/track-(?:pixel|click)\/?$/.test(req.path);
  callback(null, opaqueUnsubscribe || publicTracking ? { ...corsOptions, origin: false } : corsOptions);
};
