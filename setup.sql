CREATE TABLE IF NOT EXISTS accounts (
                                        id            serial PRIMARY KEY,
                                        username      citext NOT NULL UNIQUE CHECK (char_length(username) <= 25),
                                        email         citext NOT NULL UNIQUE,
                                        password_hash varchar(255) NOT NULL,
                                        profile_pic_id varchar(32),
                                        created_at    timestamptz NOT NULL DEFAULT now()
);


-- Catalog of item types
CREATE TABLE IF NOT EXISTS items (
    id serial PRIMARY KEY,
    name varchar(150) NOT NULL,
    brand varchar(100),
    series varchar(150),
    quality varchar(25),
    image TEXT,
    rarity varchar(25)
);

CREATE TABLE IF NOT EXISTS friendships (
                                           id           serial PRIMARY KEY,
                                           requester_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                                           addressee_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                                           status       varchar(10) NOT NULL DEFAULT 'pending'
                                               CHECK (status IN ('pending', 'accepted', 'blocked')),
                                           created_at   timestamptz NOT NULL DEFAULT now(),
                                           responded_at timestamptz,
                                           CHECK (requester_id <> addressee_id)
);

-- one row per pair, regardless of who sent the request
CREATE UNIQUE INDEX IF NOT EXISTS uq_friendship_pair
    ON friendships (LEAST(requester_id, addressee_id), GREATEST(requester_id, addressee_id));

CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);
CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id, status);

-- The many-to-many: one row = one owned copy of an item
CREATE TABLE IF NOT EXISTS collection_items (
                                                id           serial PRIMARY KEY,
                                                account_id   integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                                                item_id      integer NOT NULL REFERENCES items(id)    ON DELETE RESTRICT,
                                                up_for_trade boolean NOT NULL DEFAULT false,
                                                acquired_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_collection_items_account ON collection_items(account_id);
CREATE INDEX IF NOT EXISTS idx_collection_items_item    ON collection_items(item_id);

CREATE TABLE IF NOT EXISTS auctions (
                                        id                          serial PRIMARY KEY,
                                        collection_item_id          integer NOT NULL REFERENCES collection_items(id) ON DELETE CASCADE,
                                        seller_id                   integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                                        starting_price              numeric NOT NULL CHECK (starting_price >= 0),
                                        current_highest_bid         numeric NOT NULL DEFAULT 0 CHECK (current_highest_bid >= 0),
                                        current_highest_bidder_id   integer REFERENCES accounts(id),
                                        description                 TEXT,
                                        image_path                  TEXT,
                                        start_time                  timestamptz NOT NULL DEFAULT now(),
                                        end_time                    timestamptz NOT NULL,
                                        status                      varchar(10) NOT NULL DEFAULT 'open'
                                            CHECK (status IN ('open', 'sold', 'cancelled', 'expired')),
                                        CHECK (end_time > start_time)
);
-- A given owned copy can only have one open auction at a time
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_auction_per_copy
    ON auctions(collection_item_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS bids (
                                    id         serial PRIMARY KEY,
                                    auction_id integer NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
                                    bidder_id  integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                                    amount     numeric NOT NULL CHECK (amount > 0),
                                    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_auctions_seller ON auctions(seller_id);


CREATE TABLE IF NOT EXISTS favorites (
    id         serial PRIMARY KEY,
    account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    item_id    integer NOT NULL REFERENCES items(id)    ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_account ON favorites(account_id);


CREATE TABLE IF NOT EXISTS wishlist_items (
    id         serial PRIMARY KEY,
    account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    item_id    integer NOT NULL REFERENCES items(id)    ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_wishlist_items_account ON wishlist_items(account_id);

SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public'
ORDER BY table_name, ordinal_position;

SELECT 'items' AS table_name, COUNT(*) AS total
FROM items
UNION ALL
SELECT 'collection_items', COUNT(*)
FROM collection_items
UNION ALL
SELECT 'auctions', COUNT(*)
FROM auctions;

SELECT id, item_id, up_for_trade
FROM collection_items;

SELECT id, collection_item_id, status, start_time, end_time
FROM auctions;