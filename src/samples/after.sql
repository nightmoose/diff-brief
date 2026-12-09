CREATE TABLE analytics.orders (
  order_id BIGINT NOT NULL PRIMARY KEY,
  customer_id INT NOT NULL,
  amount NUMERIC(12, 2),
  status VARCHAR(32) NOT NULL,
  ordered_at TIMESTAMP,
  gift_note VARCHAR(255)
);
