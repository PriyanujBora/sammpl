-- samppl Pro: a one-time purchase through the payment provider's hosted
-- checkout (Polar or Dodo Payments). The signed webhook sets pro_at; a
-- refund clears it. pro_ref is the provider's order / payment id.
ALTER TABLE users ADD COLUMN pro_at INTEGER;
ALTER TABLE users ADD COLUMN pro_ref TEXT;
CREATE INDEX users_pro_ref_idx ON users (pro_ref);
