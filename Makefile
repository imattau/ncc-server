SHELL := /bin/bash

.PHONY: install install-compose-host first-run-identity bundle-provision-services bundle-enable-tor bundle-reconcile-public-ip bundle-add-admin bundle-add-agent bundle-upgrade bundle-upgrade-dry-run uninstall status logs verify check-nat smoke build-test-app deploy-test-app bundle-deploy-test-app init-test-identity publish-test-locator enable-tls disable-tls enable-tor enable-relay-proxy disable-relay-proxy provision-ditto-relay install-ditto-relay test-ditto-wss stage-npanel bundle-config bundle-build bundle-pull bundle-up bundle-down bundle-logs bundle-health bundle-configure-npanel bundle-configure-ditto-web service-new service-check service-build service-add service-install service-upgrade service-rollback service-remove service-package service-list service-private service-public service-rekey test-services test-node-agent mcp-npack mcp-npack-stage

install:
	sudo ./scripts/install.sh

install-compose-host:
	sudo ./scripts/install-compose-host.sh

first-run-identity:
	node ./test-app/scripts/first-run-identity.mjs $(NCC_SETUP_ARGS)

bundle-provision-services:
	sudo python3 ./scripts/provision-compose-services.py

bundle-enable-tor:
	sudo python3 ./scripts/enable-compose-tor.py

bundle-reconcile-public-ip:
	sudo ./scripts/reconcile-public-ip.py

bundle-add-admin:
	@test -n "$(NPUB)" || (echo 'Usage: make bundle-add-admin NPUB=npub1...' >&2; exit 2)
	sudo python3 ./scripts/add-compose-admin.py "$(NPUB)"

bundle-add-agent:
	@test -n "$(NPUB)" || (echo 'Usage: make bundle-add-agent NPUB=npub1... [ROLE=agent:diagnose|agent:remediate]' >&2; exit 2)
	sudo python3 ./scripts/add-compose-agent.py "$(NPUB)" "$(or $(ROLE),agent:diagnose)"

# Run the same full upgrade the admin panel's Server Upgrade button runs.
# REF is a release tag, for example v0.2.13. This is also the one-time path
# for an install that predates the upgrade helper.
bundle-upgrade:
	@test -n "$(REF)" || (echo 'Usage: sudo make bundle-upgrade REF=v0.2.13' >&2; exit 2)
	sudo python3 ./scripts/upgrade-compose-host.py --manual --target "$(REF)"

bundle-upgrade-dry-run:
	@test -n "$(REF)" || (echo 'Usage: sudo make bundle-upgrade-dry-run REF=v0.2.13' >&2; exit 2)
	sudo python3 ./scripts/upgrade-compose-host.py --manual --target "$(REF)" --dry-run

uninstall:
	sudo ./scripts/uninstall.sh

status:
	systemctl status caddy ncc-sidecar --no-pager

logs:
	sudo journalctl -u caddy -u ncc-sidecar -f

verify:
	@test -n "$(NPUB)" || (echo 'Usage: make verify NPUB=npub1... [SERVICE=web] [RELAYS="wss://..."]' >&2; exit 2)
	./scripts/verify-locator.sh "$(NPUB)" "$(or $(SERVICE),web)" $(RELAYS)

check-nat:
	./scripts/check-nat.sh $(WAN_IP)

smoke:
	./tests/smoke.sh

build-test-app:
	npm --prefix test-app run build

deploy-test-app:
	sudo rsync -a --chown=root:caddy public/ /srv/ncc-server/public/

bundle-deploy-test-app:
	@test -n "$(TARGET)" || (echo 'Usage: make bundle-deploy-test-app TARGET=user@host' >&2; exit 2)
	./scripts/deploy-compose-test-app.sh "$(TARGET)"

init-test-identity:
	node test-app/scripts/initialize-test-identity.mjs

publish-test-locator:
	node scripts/publish-test-locator.mjs

enable-tls:
	@test -n "$(SERVICE_RECORD_ID)" || (echo 'Usage: sudo make enable-tls SERVICE_RECORD_ID=<numeric-sidecar-service-id>' >&2; exit 2)
	sudo ./scripts/enable-tls.sh "$(SERVICE_RECORD_ID)"

disable-tls:
	sudo ./scripts/disable-tls.sh

enable-tor:
	@test -n "$(SERVICE_RECORD_ID)" || (echo 'Usage: sudo make enable-tor SERVICE_RECORD_ID=<numeric-sidecar-service-id> [TOR_TARGET_PORT=8080]' >&2; exit 2)
	sudo ./scripts/enable-tor.sh "$(SERVICE_RECORD_ID)" "$(or $(TOR_TARGET_PORT),8080)"

enable-relay-proxy:
	@test -n "$(SERVICE_RECORD_ID)" || (echo 'Usage: sudo make enable-relay-proxy SERVICE_RECORD_ID=<numeric-sidecar-service-id>' >&2; exit 2)
	sudo ./scripts/enable-relay-proxy.sh "$(SERVICE_RECORD_ID)"

disable-relay-proxy:
	sudo ./scripts/disable-relay-proxy.sh

provision-ditto-relay:
	@test -n "$(RELAY_URL)" || (echo 'Usage: sudo make provision-ditto-relay RELAY_URL=wss://<public-address>:8444/' >&2; exit 2)
	sudo ./scripts/provision-ditto-relay.py "$(RELAY_URL)"

install-ditto-relay:
	sudo ./scripts/install-ditto-relay.sh

test-ditto-wss:
	@test -n "$(RELAY_URL)" || (echo 'Usage: make test-ditto-wss RELAY_URL=wss://<public-address>:8443/relay/' >&2; exit 2)
	NODE_TLS_REJECT_UNAUTHORIZED=0 node ./scripts/test-ditto-wss.mjs "$(RELAY_URL)"

stage-npanel:
	@test -n "$(NPANEL_BINARY)" || (echo 'Usage: make stage-npanel NPANEL_BINARY=/path/to/static-npanel-binary' >&2; exit 2)
	./scripts/stage-npanel-binary.sh "$(NPANEL_BINARY)"

bundle-config:
	./scripts/compose-bundle.sh config

bundle-build:
	@echo 'Local image builds are no longer used by the host installer; pulling the published component images.'
	$(MAKE) bundle-pull

bundle-pull:
	./scripts/compose-bundle.sh pull

bundle-configure-npanel:
	@set -a; . ./.env; set +a; /opt/ncc-sidecar/.node/bin/node ./scripts/configure-npanel-host.mjs

bundle-configure-ditto-web:
	@set -a; . ./.env; set +a; /opt/ncc-sidecar/.node/bin/node ./scripts/configure-ditto-web.mjs

bundle-up: bundle-pull bundle-configure-ditto-web bundle-config
	./scripts/compose-bundle.sh up -d

bundle-down:
	./scripts/compose-bundle.sh down

bundle-logs:
	./scripts/compose-bundle.sh logs -f --tail=100

bundle-health:
	./scripts/check-container-stack.sh

service-new:
	@test -n "$(NAME)" || (echo 'Usage: make service-new NAME=hello [DIR=./hello] [IMAGE=ghcr.io/acme/hello:latest] [PUBLIC_PORT=8450] [BACKEND_PORT=18080] [CONTAINER_PORT=8080]' >&2; exit 2)
	python3 ./scripts/scaffold-service.py --name "$(NAME)" $(if $(DISPLAY_NAME),--display-name "$(DISPLAY_NAME)") $(if $(DIR),--dir "$(DIR)") $(if $(IMAGE),--image "$(IMAGE)") $(if $(PUBLIC_PORT),--public-port "$(PUBLIC_PORT)") $(if $(BACKEND_PORT),--backend-port "$(BACKEND_PORT)") $(if $(CONTAINER_PORT),--container-port "$(CONTAINER_PORT)") $(if $(FORCE),--force)

service-check:
	@test -n "$(PACKAGE)$(NPK)$(REF)" || (echo 'Usage: make service-check PACKAGE=./hello | NPK=./hello.npk | REF=npub.../hello@1.0.0' >&2; exit 2)
	./scripts/check-service.py $(if $(PACKAGE),--package "$(PACKAGE)") $(if $(NPK),--npk "$(NPK)") $(if $(REF),--ref "$(REF)") $(if $(SIGNED),--signed) $(if $(ONLINE),--online) $(if $(JSON),--json) $(if $(PRINT_COMPOSE),--print-compose)

service-build:
	@test -n "$(PACKAGE)" -a -n "$(IMAGE)" || (echo 'Usage: make service-build PACKAGE=./hello IMAGE=ghcr.io/acme/hello:dev [PUSH=1]' >&2; exit 2)
	docker build -t "$(IMAGE)" "$(PACKAGE)"
	@if [ "$(PUSH)" = "1" ]; then docker push "$(IMAGE)"; fi
	@echo "Built $(IMAGE). Resolve the digest with:"
	@echo "  docker buildx imagetools inspect $(IMAGE)"

service-add:
	@test -n "$(PACKAGE)" || (echo 'Usage: sudo make service-add PACKAGE=/path/to/service-package [UPGRADE=1] [DRY_RUN=1] [PRIVATE=1] [RECIPIENTS="npub1..."] [NO_ADMINS=1]' >&2; exit 2)
	sudo ./scripts/add-compose-service.py "$(PACKAGE)" $(if $(UPGRADE),--upgrade) $(if $(DRY_RUN),--dry-run) $(if $(PRIVATE),--private) $(if $(RECIPIENTS),--recipient "$(RECIPIENTS)") $(if $(NO_ADMINS),--no-admins)

# Change which keys may resolve a service's encrypted locator. A private
# service publishes its NCC-02 anchor without an endpoint and its NCC-05
# locator NIP-44-encrypted to each recipient. The operator key is always a
# recipient; node admins are added unless NO_ADMINS=1.
service-list:
	sudo python3 ./scripts/service_visibility.py list

service-private:
	@test -n "$(SERVICE)" || (echo 'Usage: sudo make service-private SERVICE=search [RECIPIENTS="npub1...,npub1..."] [NO_ADMINS=1] [NEW_IDENTITY=1]' >&2; exit 2)
	sudo python3 ./scripts/service_visibility.py set --service "$(SERVICE)" --mode private $(if $(RECIPIENTS),--recipients "$(RECIPIENTS)") $(if $(NO_ADMINS),--no-admins) $(if $(NEW_IDENTITY),--new-identity) $(if $(NO_RETIRE),--no-retire)

service-public:
	@test -n "$(SERVICE)" || (echo 'Usage: sudo make service-public SERVICE=search' >&2; exit 2)
	sudo python3 ./scripts/service_visibility.py set --service "$(SERVICE)" --mode public $(if $(NEW_IDENTITY),--new-identity) $(if $(NO_RETIRE),--no-retire)

# Give one service a new signing npub. Old records are expired and republished
# as a private, endpoint-less anchor unless NO_RETIRE=1 is set.
service-rekey:
	@test -n "$(SERVICE)" || (echo 'Usage: sudo make service-rekey SERVICE=search [NO_RETIRE=1]' >&2; exit 2)
	sudo python3 ./scripts/service_visibility.py rekey --service "$(SERVICE)" $(if $(NO_RETIRE),--no-retire)

# Replace an installed service and keep its previous package for rollback.
service-upgrade:
	@test -n "$(PACKAGE)$(REF)$(NPK)" || (echo 'Usage: sudo make service-upgrade PACKAGE=/path/to/service-package  OR  REF=<publisher>/<name>[@version]  OR  NPK=/path/file.npk' >&2; exit 2)
	sudo ./scripts/add-compose-service.py $(if $(PACKAGE),"$(PACKAGE)",$(if $(REF),--ref "$(REF)",--npk "$(NPK)")) --upgrade $(if $(YES),--yes) $(if $(PRIVATE),--private) $(if $(RECIPIENTS),--recipient "$(RECIPIENTS)") $(if $(NO_ADMINS),--no-admins)

service-rollback:
	@test -n "$(SERVICE)" || (echo 'Usage: sudo make service-rollback SERVICE=hello' >&2; exit 2)
	sudo ./scripts/rollback-compose-service.py "$(SERVICE)"

service-remove:
	@test -n "$(SERVICE)" || (echo 'Usage: sudo make service-remove SERVICE=hello [PURGE=1] [YES=1]' >&2; exit 2)
	sudo ./scripts/remove-compose-service.py --service "$(SERVICE)" $(if $(PURGE),--purge) $(if $(YES),--yes)

# Install a signed npack service package (REF=npub/name[@version]) or a local
# .npk descriptor (NPK=/path/file.npk). Pass YES=1 to skip the publisher
# confirmation prompt.
service-install:
	@test -n "$(REF)$(NPK)" || (echo 'Usage: sudo make service-install REF=<publisher>/<name>[@version]  OR  NPK=/path/file.npk [UPGRADE=1] [DRY_RUN=1] [YES=1]' >&2; exit 2)
	sudo ./scripts/add-compose-service.py $(if $(REF),--ref "$(REF)",--npk "$(NPK)") $(if $(UPGRADE),--upgrade) $(if $(DRY_RUN),--dry-run) $(if $(YES),--yes) $(if $(PRIVATE),--private) $(if $(RECIPIENTS),--recipient "$(RECIPIENTS)") $(if $(NO_ADMINS),--no-admins)

# Build and publish an NCC service descriptor with npack. Requires the npack
# CLI and a publisher key; see docs/npack-services.md.
service-package:
	@test -n "$(SERVICE_DIR)" -a -n "$(VERSION)" -a -n "$(PUBLISHER)" -a -n "$(OUTPUT)" || (echo 'Usage: make service-package SERVICE_DIR=dir VERSION=1.0.0 PUBLISHER=npub... OUTPUT=name.npk' >&2; exit 2)
	./scripts/npack-service.py build --service-dir "$(SERVICE_DIR)" --version "$(VERSION)" --publisher "$(PUBLISHER)" --output "$(OUTPUT)" $(if $(IMAGE),--image "$(IMAGE)") $(if $(ARCH),--arch "$(ARCH)") $(if $(REPO),--repo "$(REPO)") $(if $(COMMIT),--commit "$(COMMIT)")

test-services:
	python3 -m pytest -q tests/test_npack_package.py tests/test_npack_install.py tests/test_templates.py tests/test_scaffold_service.py tests/test_check_service.py tests/test_service_lifecycle.py tests/test_tor_remove_onion.py
	./tests/test_template_runtime.sh
	./tests/test_example_runtime.sh

test-node-agent:
	node --test container/sidecar/test/*.test.mjs

mcp-npack-stage:
	node mcp/packaging/npack/build-npack.mjs

mcp-npack:
	node mcp/packaging/npack/build-npack.mjs --pack

