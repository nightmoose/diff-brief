CREATE TABLE analytics.orders (
  order_id BIGINT NOT NULL PRIMARY KEY,
  customer_id BIGINT NOT NULL,
  amt NUMERIC(12, 2),
  discount_code VARCHAR(32),
  status VARCHAR(32) NOT NULL,
  ordered_at TIMESTAMP
);
