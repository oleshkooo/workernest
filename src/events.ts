import { collectModules, type Injectable, type Module } from './di'

interface JobStatics {
    readonly cron: string
}

export interface Job {
    run(): void | Promise<void>
}

export type JobClass = Injectable & JobStatics & (abstract new (...args: never[]) => Job)

interface QueueConsumerStatics {
    readonly queue: string
}

export interface QueueConsumer {
    consume(): void | Promise<void>
}

export type QueueConsumerClass = Injectable & QueueConsumerStatics & (abstract new (...args: never[]) => QueueConsumer)

export const isJobClass = (key: unknown): key is JobClass =>
    typeof key === 'function' && 'cron' in key && typeof key.cron === 'string'

export const isQueueConsumerClass = (key: unknown): key is QueueConsumerClass =>
    typeof key === 'function' && 'queue' in key && typeof key.queue === 'string'

export const collectProviderClasses = <T>(root: Module, isWanted: (key: unknown) => key is T): readonly T[] =>
    collectModules(root)
        .flatMap(module => module.providers)
        .map(provider => provider.key)
        .filter(key => isWanted(key))
