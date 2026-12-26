# Capability statement on Cloudflare R2

Run from this folder. The first line keeps the ICUE sign-in separate from any
other Cloudflare account on this computer:

    export XDG_CONFIG_HOME="$HOME/.config/icue-cloudflare"
    npx wrangler@4 login
    npx wrangler@4 r2 bucket create icue-files
    npx wrangler@4 r2 object put icue-files/docs/capability_statement.pdf --remote \
      --file ../../public/docs/capability_statement.pdf --content-type application/pdf
    npx wrangler@4 deploy

Deploy prints an address such as `https://icue-files.<account>.workers.dev`.
The site switches over once `/docs/capability_statement.pdf` redirects there.
