import { Args, Flags } from '@oclif/core';

import { DockerCommand } from '../../docker-command.js';

export default class DockerConfigure extends DockerCommand {
  static description = [
    'Change settings of an instance, then recreate it (the data volume stays). Only the given flags change; ' +
      'other lines of its .env are kept.',
    'The storage flags hold for sites created afterwards; existing sites stay where they are. The S3 key is never ' +
      'a flag: it is read from FOLIWAKE_STORAGE_ACCESS_KEY_ID and FOLIWAKE_STORAGE_SECRET_ACCESS_KEY in the ' +
      'environment of this command, else the one the instance has is kept, else it is asked hidden. ' +
      'A new key is also that of the existing sites that use the key of the instance: it must open their buckets too.',
  ].join('\n');

  static examples = [
    '<%= config.bin %> docker configure --traces jaeger',
    '<%= config.bin %> docker configure --cache varnish --cache-port 8090',
    '<%= config.bin %> docker configure staging --port 8082',
    '<%= config.bin %> docker configure --traces external --otlp-endpoint https://otlp.example.com',
    '<%= config.bin %> docker configure --storage-endpoint https://s3.example.com',
  ];

  static args = {
    name: Args.string({
      description: 'instance name (default: the only one; asked in a terminal when there are several)',
    }),
  };

  static flags = {
    traces: Flags.string({
      options: ['none', 'jaeger', 'external'],
      description: 'traces: none, Jaeger beside the server, or your own OTLP collector',
    }),
    port: Flags.string({
      description: 'port on this computer (the public address follows when it was the default http://localhost:<port>)',
    }),
    bind: Flags.string({ description: 'address the port is published on (127.0.0.1 or 0.0.0.0)' }),
    'public-origin': Flags.string({ description: 'where browsers and `foliwake login` reach the server' }),
    domain: Flags.string({ description: 'sites at <site>.live.<domain> and <site>.preview.<domain>' }),
    image: Flags.string({ description: 'the image (tag or digest)' }),
    cache: Flags.string({
      options: ['none', 'varnish'],
      description: 'a Varnish in front of the live sites, on a port of its own (none: remove it)',
    }),
    'cache-port': Flags.string({
      description: 'with --cache varnish: its port (default: the first free one from 8090)',
    }),
    'storage-endpoint': Flags.string({
      description: 'the S3 endpoint (https://…) for sites created from now on',
    }),
    'storage-region': Flags.string({ description: 'its region (default: as it is, else us-east-1; `auto` on R2)' }),
    'storage-bucket': Flags.string({
      description:
        'the bucket name of each new site; it must hold {site} (default: as it is, else foliwake-{org}-{site})',
    }),
    'storage-create-buckets': Flags.boolean({
      allowNo: true,
      description: 'the key may create buckets (default: as it is, else yes)',
    }),
    'jaeger-store': Flags.string({
      options: ['memory', 'badger'],
      description: 'with --traces jaeger: in memory (default) or on disk for a week',
    }),
    'jaeger-port': Flags.string({ description: 'with --traces jaeger: the UI port on 127.0.0.1' }),
    'trace-url-template': Flags.string({
      description:
        'with traces to your own collector: its trace page with {traceId} ' +
        '(FOLIWAKE_TRACE_URL_TEMPLATE; "" removes it). With Jaeger the CLI sets it',
    }),
    'otlp-endpoint': Flags.string({
      description:
        'with --traces external: the OTLP/HTTP endpoint (headers from $OTEL_EXPORTER_OTLP_HEADERS or asked hidden)',
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(DockerConfigure);
    const ctx = await this.dockerContext(flags.interactive);
    const instance = await this.instance(ctx, args.name);
    const { runConfigure } = await import('../../docker/update.js');
    process.exitCode = await runConfigure(ctx, instance, {
      traces: flags.traces,
      port: flags.port,
      bind: flags.bind,
      publicOrigin: flags['public-origin'],
      domain: flags.domain,
      image: flags.image,
      jaegerStore: flags['jaeger-store'],
      jaegerPort: flags['jaeger-port'],
      otlpEndpoint: flags['otlp-endpoint'],
      traceUrlTemplate: flags['trace-url-template'],
      cache: flags.cache,
      cachePort: flags['cache-port'],
      storageEndpoint: flags['storage-endpoint'],
      storageRegion: flags['storage-region'],
      storageBucket: flags['storage-bucket'],
      storageCreateBuckets: flags['storage-create-buckets'],
    });
  }
}
