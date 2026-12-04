
import express from "express";

const app = express();
app.use(express.json({ limit: "2mb" }));

const PORT = process.env.PORT || 3000;
const ADMIN_TOKEN = process.env.ADMIN_TOKEN;

// Current upstream tunnel URL.
// NOTE: This is in-memory and resets when Render restarts.
let upstreamUrl = process.env.UPSTREAM_URL || "";

function validTunnel(value) {
  try {
    const parsed = new URL(value);

    return (
      parsed.protocol === "https:" &&
      parsed.hostname.endsWith(".trycloudflare.com") &&
      parsed.pathname === "/"
    );
  } catch {
    return false;
  }
}

function requireAdmin(req, res, next) {
  const token = req.headers.authorization?.replace("Bearer ", "");

  if (!ADMIN_TOKEN || token !== ADMIN_TOKEN) {
    return res.status(401).json({
      error: "Unauthorized"
    });
  }

  next();
}

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "online",
    service: "Witherly Image Gateway",
    configured: Boolean(upstreamUrl)
  });
});

// Update the active Cloudflare URL
app.post("/v1/changeurl", requireAdmin, (req, res) => {
  const newUrl = req.body?.url || req.query.url;

  if (!newUrl || !validTunnel(newUrl)) {
    return res.status(400).json({
      error: "Provide a valid HTTPS trycloudflare.com URL"
    });
  }

  upstreamUrl = newUrl.replace(/\/+$/, "");

  console.log("Updated image upstream:", upstreamUrl);

  res.json({
    success: true,
    message: "Witherly Image upstream updated",
    configured: true
  });
});

// Proxy image generation requests
app.post("/v1/images", async (req, res) => {
  if (!upstreamUrl) {
    return res.status(503).json({
      error: "Image generation server is not configured"
    });
  }

  try {
    const upstream = await fetch(
      `${upstreamUrl}/v1/images`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "image/png"
        },
        body: JSON.stringify(req.body),
        signal: AbortSignal.timeout(900000)
      }
    );

    const contentType = upstream.headers.get("content-type") || "";

    if (!upstream.ok) {
      const errorText = await upstream.text();

      return res.status(upstream.status).json({
        error: "Upstream image generation failed",
        details: errorText.slice(0, 2000)
      });
    }

    if (!contentType.startsWith("image/")) {
      return res.status(502).json({
        error: "Upstream did not return an image",
        contentType
      });
    }

    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Cache-Control",
      "no-store"
    );

    const image = Buffer.from(await upstream.arrayBuffer());

    res.setHeader("Content-Length", image.length);
    return res.status(upstream.status).send(image);

  } catch (error) {
    console.error("Image proxy error:", error);

    return res.status(502).json({
      error: "Could not reach the current image generation server",
      details: error.message
    });
  }
});

app.listen(PORT, () => {
  console.log(`Witherly Image Gateway running on port ${PORT}`);
});
