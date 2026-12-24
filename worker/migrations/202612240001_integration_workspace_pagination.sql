-- Bounded integration workspace history ordering; additive metadata indexes only.
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace_page ON api_keys(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_api_keys_workspace_client_page ON api_keys(client_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_workspace_page ON webhook_events(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_integration_workspace_page ON integration_requests(updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_integration_workspace_client_page ON integration_requests(client_id, updated_at DESC, id DESC);
